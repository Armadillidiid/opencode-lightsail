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
  type DeploymentRecord,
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

  static readonly layerNoDeps: Layer.Layer<
    DeploymentService,
    never,
    CdkToolkit | SsmSecrets
  > = Layer.effect(
    DeploymentService,
    Effect.gen(function* () {
      return yield* makeDeploymentService();
    }),
  );

  static readonly layer: Layer.Layer<DeploymentService> = this.layerNoDeps.pipe(
    Layer.provide(Layer.mergeAll(CdkToolkit.layer, SsmSecrets.layer)),
  );

  static readonly layerWithOptions = (
    options: DeploymentServiceOptions = {},
  ): Layer.Layer<DeploymentService, never, CdkToolkit | SsmSecrets> =>
    Layer.effect(DeploymentService, makeDeploymentService(options));
}

export interface DeploymentServiceOptions {
  readonly now?: () => string;
  readonly makeId?: () => string;
  /**
   * Test seam notified after every committed snapshot change. Production
   * callers omit it; tests use it to await transitions without polling.
   */
  readonly onChange?: (snapshot: DeploymentSnapshot) => Effect.Effect<void>;
}

const makeDeploymentService = (options: DeploymentServiceOptions = {}) => {
  const now = options.now ?? (() => new Date().toISOString());
  const makeId = options.makeId ?? (() => crypto.randomUUID());

  return Effect.gen(function* () {
    const toolkit = yield* CdkToolkit;
    const ssm = yield* SsmSecrets;
    const scope = yield* Effect.scope;
    const stateRef = yield* Ref.make<RegistryState>(initialRegistryState());

    const notify = (record: DeploymentRecord): Effect.Effect<void> => {
      const onChange = options.onChange;
      return onChange === undefined
        ? Effect.void
        : onChange(snapshotOf(record));
    };

    const notifyChanges = (
      before: RegistryState,
      after: RegistryState,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const onChange = options.onChange;
        if (onChange === undefined) {
          return;
        }
        for (const [id, record] of after.records) {
          if (before.records.get(id) !== record) {
            yield* onChange(snapshotOf(record));
          }
        }
      });

    const updateState = (
      update: (state: RegistryState) => RegistryState,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const [before, after] = yield* Ref.modify(
          stateRef,
          (
            state,
          ): readonly [
            readonly [RegistryState, RegistryState],
            RegistryState,
          ] => {
            const next = update(state);
            return [[state, next], next];
          },
        );
        yield* notifyChanges(before, after);
      });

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

      yield* notify(transition.record);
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

    const deleteDeployment = Effect.fn("DeploymentService.delete")(function* (
      id: string,
    ) {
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
          yield* notify(transition.record);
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
    });

    const revealPassword = Effect.fn("DeploymentService.revealPassword")(
      function* (id: string) {
        const [transition, before] = yield* Ref.modify(
          stateRef,
          (
            state,
          ): readonly [
            readonly [RevealTransition, RegistryState],
            RegistryState,
          ] => {
            const result = revealDeploymentPassword(state, id);
            return [[result, state], result.state];
          },
        );
        yield* notifyChanges(before, transition.state);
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
  });
};
