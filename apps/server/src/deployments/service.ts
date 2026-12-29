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
  type DeploymentConflictKind,
} from "./errors.ts";
import { createDeploymentIdentity } from "./identity.ts";
import {
  consumeRevealSlot,
  InitialRevealSlot,
  revealUnavailableMessage,
} from "./password-reveal.ts";
import {
  appendEventToRecord,
  isTerminal,
  NoDeletion,
  pruneState,
  releaseActive,
  replaceRecord,
  type DeploymentRecord,
  type RegistryState,
} from "./records.ts";
import { validateDeploymentRequest } from "./request.ts";
import { runDeployment, type DeploymentRunnerDeps } from "./runner.ts";
import { baseRecordView, snapshotOf } from "./snapshots.ts";
import { SsmSecrets } from "./ssm.ts";

interface ConflictDecision {
  readonly outcome: "conflict";
  readonly message: string;
  readonly conflictKind: DeploymentConflictKind;
}

type CreateDecision = ConflictDecision | undefined;

const conflictDecision = (
  message: string,
  conflictKind: DeploymentConflictKind,
): ConflictDecision => ({
  outcome: "conflict",
  message,
  conflictKind,
});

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
      const stateRef = yield* Ref.make<RegistryState>({
        records: new Map(),
        active: null,
        nextOrder: 0,
      });

      const updateRecord = (
        id: string,
        update: (record: DeploymentRecord) => DeploymentRecord,
      ): Effect.Effect<void> =>
        Ref.update(stateRef, (state) => {
          const record = state.records.get(id);
          if (record === undefined) {
            return state;
          }
          const next = update(record);
          return next === record ? state : replaceRecord(state, next);
        });

      const finishRecord = (
        id: string,
        update: (record: DeploymentRecord) => DeploymentRecord,
      ): Effect.Effect<void> =>
        Ref.update(stateRef, (state) => {
          const record = state.records.get(id);
          if (record === undefined || isTerminal(record.status)) {
            return state;
          }
          const nextRecord = update(record);
          return pruneState(
            releaseActive(replaceRecord(state, nextRecord), {
              kind: "deployment",
              id,
            }),
          );
        });

      const runnerDeps: DeploymentRunnerDeps = {
        toolkit,
        ssm,
        now,
        updateRecord,
        finishRecord,
      };
      const deletionDeps: DeletionRunnerDeps = {
        toolkit,
        now,
        updateState: (update) => Ref.update(stateRef, update),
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
        const initialRecord: DeploymentRecord = {
          identity: deploymentIdentity,
          target: {
            region: validated.region,
            profile: validated.profile,
          },
          status: "queued",
          phase: "queued",
          createdAt,
          startedAt: null,
          finishedAt: null,
          events: [],
          lastSeq: 0,
          truncated: false,
          order: 0,
          deletion: NoDeletion,
          revealSlot: InitialRevealSlot,
        };
        const record = appendEventToRecord(
          initialRecord,
          "info",
          "Deployment queued",
          now(),
        );

        const conflict = yield* Ref.modify(
          stateRef,
          (state): readonly [CreateDecision, RegistryState] => {
            if (state.active !== null) {
              return [
                conflictDecision(
                  state.active.kind === "deployment"
                    ? "A deployment is already queued or running."
                    : "A deployment is being deleted.",
                  "active_operation",
                ),
                state,
              ];
            }
            const order = state.nextOrder;
            const records = new Map(state.records);
            records.set(deploymentIdentity.id, { ...record, order });
            return [
              undefined,
              {
                records,
                active: { kind: "deployment", id: deploymentIdentity.id },
                nextOrder: order + 1,
              },
            ];
          },
        );
        if (conflict !== undefined) {
          return yield* Effect.fail(
            new DeploymentConflict({
              message: conflict.message,
              kind: conflict.conflictKind,
            }),
          );
        }

        yield* Effect.forkIn(
          runDeployment(runnerDeps, deploymentIdentity, validated),
          scope,
        );
        return { id: deploymentIdentity.id };
      });

      const list = Effect.fn("DeploymentService.list")(function* () {
        const state = yield* Ref.get(stateRef);
        return [...state.records.values()]
          .filter((record) => record.deletion.state !== "deleted")
          .sort((left, right) => right.order - left.order)
          .map(baseRecordView);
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
        const decision = yield* Ref.modify(stateRef, (state) =>
          planDeletion(state, id, now),
        );
        switch (decision.outcome) {
          case "missing":
            return yield* Effect.fail(notFound(id));
          case "conflict":
            return yield* Effect.fail(
              new DeploymentConflict({
                message: decision.message,
                kind: decision.conflictKind,
              }),
            );
          case "started": {
            const state = yield* Ref.get(stateRef);
            const record = state.records.get(id);
            if (record === undefined) {
              return yield* Effect.fail(notFound(id));
            }
            const snapshot = snapshotOf(record);
            yield* Effect.forkIn(
              runDeletion(deletionDeps, id, decision.identity, decision.target),
              scope,
            );
            return snapshot;
          }
        }
      });

      const revealPassword = Effect.fn("DeploymentService.revealPassword")(
        function* (id: string) {
          const outcome = yield* Ref.modify(
            stateRef,
            (
              state,
            ): readonly [
              (
                | ReturnType<typeof consumeRevealSlot>["outcome"]
                | { readonly kind: "missing" }
              ),
              RegistryState,
            ] => {
              const record = state.records.get(id);
              if (record === undefined) {
                return [{ kind: "missing" }, state];
              }
              const consumed = consumeRevealSlot(record.revealSlot);
              if (consumed.nextSlot === record.revealSlot) {
                return [consumed.outcome, state];
              }
              return [
                consumed.outcome,
                replaceRecord(state, {
                  ...record,
                  revealSlot: consumed.nextSlot,
                }),
              ];
            },
          );
          switch (outcome.kind) {
            case "missing":
              return yield* Effect.fail(notFound(id));
            case "revealed":
              return { password: outcome.password };
            case "unavailable":
              return yield* Effect.fail(
                new RevealUnavailable({
                  message: revealUnavailableMessage(outcome.reason),
                  reason: outcome.reason,
                }),
              );
          }
        },
      );

      return { create, delete: deleteDeployment, get, list, revealPassword };
    }),
  );
};

export const DeploymentServiceLive: Layer.Layer<
  DeploymentService,
  never,
  CdkToolkit | SsmSecrets
> = makeDeploymentServiceLive();
