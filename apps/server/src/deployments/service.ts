import { Context, Effect, Layer, Ref, Result } from "effect";
import type {
  AwsIdentity,
  DeploymentCreated,
  DeploymentPasswordRevealResponse,
  DeploymentRequest,
  DeploymentSnapshot,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import { CdkToolkit } from "./cdk-toolkit.ts";
import {
  planDeletion,
  runDeletion,
  type DeletionRunnerDeps,
} from "./deletion.ts";
import {
  DeploymentConflict,
  DeploymentInvalidRequest,
  DeploymentNotFound,
  RevealUnavailable,
} from "./errors.ts";
import { createDeploymentIdentity } from "./identity.ts";
import { revealUnavailableMessage } from "./password-reveal.ts";
import { validateDeploymentRequest } from "./request.ts";
import {
  createDeployment,
  initialRegistryState,
  listSummaries,
  revealDeploymentPassword,
  snapshotOf,
  type CreateTransition,
  type RegistryState,
  type RevealTransition,
} from "./registry.ts";
import { runDeployment, type DeploymentRunnerDeps } from "./runner.ts";
import { SsmSecrets } from "./ssm.ts";

const notFound = (id: string): DeploymentNotFound =>
  new DeploymentNotFound({
    message: 'Deployment "' + id + '" was not found',
    deploymentId: id,
  });

export interface DeploymentGetOptions {
  readonly afterSeq?: number;
}

export interface DeploymentServiceService {
  readonly create: (
    request: DeploymentRequest,
    identity: AwsIdentity,
  ) => Effect.Effect<
    DeploymentCreated,
    DeploymentInvalidRequest | DeploymentConflict
  >;
  readonly list: () => Effect.Effect<Array<DeploymentSummary>>;
  readonly get: (
    id: string,
    options?: DeploymentGetOptions,
  ) => Effect.Effect<DeploymentSnapshot, DeploymentNotFound>;
  readonly delete: (
    id: string,
  ) => Effect.Effect<
    DeploymentSnapshot,
    DeploymentNotFound | DeploymentConflict
  >;
  readonly revealPassword: (
    id: string,
  ) => Effect.Effect<
    DeploymentPasswordRevealResponse,
    DeploymentNotFound | RevealUnavailable
  >;
}

export class DeploymentService extends Context.Service<
  DeploymentService,
  DeploymentServiceService
>()("opencode-bazook/server/DeploymentService") {
  static readonly layerOf = (
    service: DeploymentServiceService,
  ): Layer.Layer<DeploymentService> =>
    Layer.succeed(DeploymentService, service);
}

export interface DeploymentServiceOptions {
  readonly now?: () => string;
  readonly makeId?: () => string;
}

export const makeDeploymentServiceLive = (
  options: DeploymentServiceOptions = {},
): Layer.Layer<DeploymentService, never, CdkToolkit | SsmSecrets> => {
  const now = options.now ?? (() => new Date().toISOString());
  const makeId = options.makeId ?? (() => crypto.randomUUID());

  return Layer.effect(
    DeploymentService,
    Effect.gen(function* () {
      const toolkit = yield* CdkToolkit;
      const ssm = yield* SsmSecrets;
      const scope = yield* Effect.scope;
      const stateRef = yield* Ref.make<RegistryState>(initialRegistryState());
      const updateState = (
        update: (state: RegistryState) => RegistryState,
      ): Effect.Effect<void> => Ref.update(stateRef, update);

      const runnerDeps: DeploymentRunnerDeps = {
        toolkit,
        ssm,
        now,
        updateState,
      };
      const deletionDeps: DeletionRunnerDeps = {
        toolkit,
        now,
        updateState,
      };

      const create = Effect.fn("DeploymentService.create")(function* (
        request: DeploymentRequest,
        awsIdentity: AwsIdentity,
      ) {
        const deploymentIdentity = createDeploymentIdentity(makeId());
        const validation = validateDeploymentRequest(
          request,
          awsIdentity,
          deploymentIdentity,
        );
        if (Result.isFailure(validation)) {
          return yield* Effect.fail(
            new DeploymentInvalidRequest({
              message: validation.failure,
            }),
          );
        }
        const validated = validation.success;
        const createdAt = now();
        const queuedTimestamp = now();

        const transition = yield* Ref.modify(
          stateRef,
          (state): readonly [CreateTransition, RegistryState] => {
            const result = createDeployment(state, {
              identity: deploymentIdentity,
              target: {
                region: validated.region,
                profile: validated.profile,
              },
              createdAt,
              queuedTimestamp,
            });
            return [result, result.state];
          },
        );
        if (transition.outcome === "conflict") {
          return yield* Effect.fail(
            new DeploymentConflict({
              message: transition.decision.message,
              kind: transition.decision.conflictKind,
            }),
          );
        }

        yield* Effect.forkIn(
          runDeployment(runnerDeps, deploymentIdentity, validated),
          scope,
        );
        return { id: transition.record.identity.id };
      });

      const list = Effect.fn("DeploymentService.list")(function* () {
        const state = yield* Ref.get(stateRef);
        return listSummaries(state);
      });

      const get = Effect.fn("DeploymentService.get")(function* (
        id: string,
        options: DeploymentGetOptions = {},
      ) {
        const afterSeq = options.afterSeq;
        const state = yield* Ref.get(stateRef);
        const record = state.records.get(id);
        if (record === undefined) {
          return yield* Effect.fail(notFound(id));
        }
        return snapshotOf(record, afterSeq ?? 0);
      });

      const deleteDeployment = Effect.fn("DeploymentService.delete")(
        function* (id: string) {
          const transition = yield* Ref.modify(stateRef, (state) =>
            planDeletion(state, id, {
              startedAt: now(),
              timestamp: now(),
            }),
          );
          switch (transition.outcome) {
            case "missing":
              return yield* Effect.fail(notFound(id));
            case "conflict":
              return yield* Effect.fail(
                new DeploymentConflict({
                  message: transition.decision.message,
                  kind: transition.decision.conflictKind,
                }),
              );
            case "started": {
              const snapshot = snapshotOf(transition.record);
              yield* Effect.forkIn(
                runDeletion(
                  deletionDeps,
                  id,
                  transition.identity,
                  transition.target,
                ),
                scope,
              );
              return snapshot;
            }
          }
        },
      );

      const revealPassword = Effect.fn("DeploymentService.revealPassword")(
        function* (id: string) {
          const transition = yield* Ref.modify(
            stateRef,
            (state): readonly [RevealTransition, RegistryState] => {
              const result = revealDeploymentPassword(state, id);
              return [result, result.state];
            },
          );
          switch (transition.outcome.kind) {
            case "missing":
              return yield* Effect.fail(notFound(id));
            case "revealed":
              return { password: transition.outcome.password };
            case "unavailable":
              return yield* Effect.fail(
                new RevealUnavailable({
                  message: revealUnavailableMessage(transition.outcome.reason),
                  reason: transition.outcome.reason,
                }),
              );
          }
        },
      );

      return {
        create,
        delete: deleteDeployment,
        get,
        list,
        revealPassword,
      };
    }),
  );
};

export const DeploymentServiceLive: Layer.Layer<
  DeploymentService,
  never,
  CdkToolkit | SsmSecrets
> = makeDeploymentServiceLive();
