import { Cause, Context, Effect, Exit, Layer, Ref, Result } from "effect";
import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
  DeploymentErrorKind,
  type AwsIdentity,
  type DeploymentCreated,
  type DeploymentDeletion,
  type DeploymentError as DeploymentErrorPayload,
  type DeploymentEvent,
  type DeploymentEventLevel,
  type DeploymentOutputs,
  type DeploymentPasswordRevealResponse,
  type DeploymentPhase,
  type DeploymentRequest,
  type DeploymentSnapshot,
  type DeploymentStatus,
  type DeploymentSummary,
} from "@opencode-bazook/contracts";
import { redactLogText } from "../redaction.ts";
import { CdkToolkit, CdkToolkitError } from "./cdk-toolkit.ts";
import { SsmSecrets, type SecretsParameterInput } from "./ssm.ts";
import {
  MaxDeploymentEvents,
  sanitizeDeploymentEventMessage,
} from "./events.ts";
import {
  consumeRevealSlot,
  InitialRevealSlot,
  passwordRevealOf,
  precheckReveal,
  resolveRevealAfterRead,
  revealUnavailableMessage,
  type RevealResolution,
  type RevealSlot,
} from "./password-reveal.ts";
import {
  createDeploymentIdentity,
  type DeploymentIdentity,
} from "./identity.ts";
import {
  validateDeploymentRequest,
  type ValidatedDeploymentInput,
} from "./request.ts";

const FinishedRetentionLimit = 20;

interface DeploymentTarget {
  readonly account: string;
  readonly region: string;
  readonly profile: string | null;
}

interface DeploymentRecord {
  readonly identity: DeploymentIdentity;
  /**
   * Internal AWS target for this Deployment. Never copied into snapshots,
   * summaries, events, logs, or persisted storage.
   */
  readonly target: DeploymentTarget;
  status: DeploymentStatus;
  phase: DeploymentPhase;
  readonly createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  readonly events: Array<DeploymentEvent>;
  lastSeq: number;
  truncated: boolean;
  order: number;
  outputs?: DeploymentOutputs;
  error?: DeploymentErrorPayload;
  deletion: DeploymentDeletion;
  /**
   * In-memory only. Never copied verbatim into snapshots, summaries, events,
   * logs, or persisted storage. Snapshots derive only its non-secret shape.
   */
  revealSlot: RevealSlot;
}

interface RegistryState {
  readonly records: ReadonlyMap<string, DeploymentRecord>;
  activeId: string | null;
  activeDeletionId: string | null;
  readonly nextOrder: number;
}

export interface DeploymentGetOptions {
  readonly afterSeq?: number;
}

export interface DeploymentServiceService {
  readonly create: (
    request: DeploymentRequest,
    identity: AwsIdentity,
  ) => Effect.Effect<
    DeploymentCreated,
    ConnectorInvalidRequest | ConnectorConflict
  >;
  readonly list: () => Effect.Effect<Array<DeploymentSummary>>;
  readonly get: (
    id: string,
    options?: DeploymentGetOptions,
  ) => Effect.Effect<DeploymentSnapshot, ConnectorNotFound>;
  readonly delete: (
    id: string,
  ) => Effect.Effect<DeploymentSnapshot, ConnectorNotFound | ConnectorConflict>;
  readonly revealPassword: (
    id: string,
  ) => Effect.Effect<
    DeploymentPasswordRevealResponse,
    ConnectorNotFound | ConnectorPasswordRevealUnavailable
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

const isTerminal = (status: DeploymentStatus): boolean =>
  status === "succeeded" || status === "failed";

const deletionView = (deletion: DeploymentDeletion): DeploymentDeletion => ({
  state: deletion.state,
  startedAt: deletion.startedAt,
  finishedAt: deletion.finishedAt,
  ...(deletion.error === undefined ? {} : { error: { ...deletion.error } }),
});

const NoDeletion: DeploymentDeletion = {
  state: "none",
  startedAt: null,
  finishedAt: null,
};

const baseRecordView = (record: DeploymentRecord) => ({
  id: record.identity.id,
  stackId: record.identity.stackId,
  status: record.status,
  phase: record.phase,
  createdAt: record.createdAt,
  startedAt: record.startedAt,
  finishedAt: record.finishedAt,
  lastSeq: record.lastSeq,
  truncated: record.truncated,
  deletion: deletionView(record.deletion),
});

const snapshotOf = (
  record: DeploymentRecord,
  afterSeq = 0,
): DeploymentSnapshot => ({
  ...baseRecordView(record),
  events: record.events.filter((event) => event.seq > afterSeq),
  ...(record.outputs === undefined ? {} : { outputs: record.outputs }),
  ...(record.error === undefined ? {} : { error: record.error }),
  passwordReveal: passwordRevealOf(record.revealSlot),
});

const pruneFinished = (
  records: ReadonlyMap<string, DeploymentRecord>,
  activeId: string | null,
  activeDeletionId: string | null = null,
): ReadonlyMap<string, DeploymentRecord> => {
  const finished = [...records.values()]
    .filter(
      (record) =>
        isTerminal(record.status) &&
        record.identity.id !== activeId &&
        record.identity.id !== activeDeletionId,
    )
    .sort((left, right) => left.order - right.order);
  if (finished.length <= FinishedRetentionLimit) {
    return records;
  }
  const evicted = finished.slice(0, finished.length - FinishedRetentionLimit);
  const next = new Map(records);
  for (const record of evicted) {
    next.delete(record.identity.id);
  }
  return next;
};

const describeFailure = (
  error: unknown,
): { readonly message: string; readonly kind?: DeploymentErrorKind } => {
  if (error instanceof CdkToolkitError) {
    return { message: error.message, kind: error.kind };
  }
  if (error instanceof Error) {
    return { message: error.message };
  }
  return { message: String(error) };
};

const describeDeletionFailure = (
  error: unknown,
): { readonly message: string; readonly kind?: DeploymentErrorKind } => {
  const failure = describeFailure(error);
  const message = sanitizeDeploymentEventMessage(failure.message);
  return failure.kind === undefined
    ? { message }
    : { message, kind: failure.kind };
};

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
        activeId: null,
        activeDeletionId: null,
        nextOrder: 0,
      });

      const appendEvent = (
        record: DeploymentRecord,
        level: DeploymentEventLevel,
        message: string,
      ): void => {
        record.lastSeq += 1;
        record.events.push({
          seq: record.lastSeq,
          timestamp: now(),
          level,
          message: sanitizeDeploymentEventMessage(message),
        });
        if (record.events.length > MaxDeploymentEvents) {
          record.events.splice(0, record.events.length - MaxDeploymentEvents);
          record.truncated = true;
        }
      };

      const updateRecord = (
        id: string,
        update: (record: DeploymentRecord) => void,
      ): Effect.Effect<void> =>
        Ref.update(stateRef, (state) => {
          const record = state.records.get(id);
          if (record !== undefined) {
            update(record);
          }
          return state;
        });

      const updatePhase = (
        id: string,
        phase: DeploymentPhase,
      ): Effect.Effect<void> =>
        updateRecord(id, (record) => {
          if (isTerminal(record.status) || record.phase === phase) {
            return;
          }
          record.phase = phase;
          appendEvent(record, "info", "Phase: " + phase);
        });

      const addEvent = (
        id: string,
        level: DeploymentEventLevel,
        message: string,
      ): Effect.Effect<void> =>
        updateRecord(id, (record) => {
          if (isTerminal(record.status)) {
            return;
          }
          appendEvent(record, level, message);
        });

      const finishRecord = (
        id: string,
        update: (record: DeploymentRecord) => void,
      ): Effect.Effect<void> =>
        Ref.update(stateRef, (state) => {
          const record = state.records.get(id);
          if (record === undefined || isTerminal(record.status)) {
            return state;
          }
          update(record);
          const activeId = state.activeId === id ? null : state.activeId;
          return {
            ...state,
            activeId,
            records: pruneFinished(
              state.records,
              activeId,
              state.activeDeletionId,
            ),
          };
        });

      const finishSuccess = (
        id: string,
        outputs: DeploymentOutputs,
        reveal: RevealResolution,
      ): Effect.Effect<void> =>
        finishRecord(id, (record) => {
          record.status = "succeeded";
          record.outputs = outputs;
          record.finishedAt = now();
          record.revealSlot = reveal.slot;
          appendEvent(record, "info", "Deployment succeeded");
          appendEvent(record, reveal.eventLevel, reveal.eventMessage);
        });

      const finishFailure = (
        id: string,
        failure: {
          readonly message: string;
          readonly kind?: DeploymentErrorKind;
        },
      ): Effect.Effect<void> => {
        const message = redactLogText(failure.message);
        return finishRecord(id, (record) => {
          record.status = "failed";
          record.error =
            failure.kind === undefined
              ? { message }
              : { message, kind: failure.kind };
          record.finishedAt = now();
          record.revealSlot = InitialRevealSlot;
          appendEvent(record, "error", message);
        });
      };

      const resolveRevealAfterSuccess = (
        precheck: ReturnType<typeof precheckReveal>,
        secretsInput: SecretsParameterInput,
      ): Effect.Effect<RevealResolution> =>
        Effect.gen(function* () {
          if (precheck.kind === "resolved") {
            return precheck.resolution;
          }
          const result = yield* ssm.getSecretsParameter({
            ...secretsInput,
            withDecryption: true,
          });
          return resolveRevealAfterRead(result);
        });

      const runDeployment = (
        deploymentIdentity: DeploymentIdentity,
        validated: ValidatedDeploymentInput,
      ): Effect.Effect<void> => {
        const id = deploymentIdentity.id;
        return Effect.gen(function* () {
          yield* updateRecord(id, (record) => {
            if (record.status !== "queued") return;
            record.status = "running";
            record.startedAt = now();
            appendEvent(record, "info", "Deployment started");
          });

          const secretsInput: SecretsParameterInput = {
            region: validated.region,
            profile: validated.profile,
            name: validated.config.secretsParameterName,
          };
          const precheckResult = yield* ssm.getSecretsParameter({
            ...secretsInput,
            withDecryption: false,
          });
          const precheck = precheckReveal(precheckResult);

          const exit = yield* Effect.exit(
            toolkit.deploy({
              identity: deploymentIdentity,
              account: validated.account,
              region: validated.region,
              profile: validated.profile,
              config: validated.config,
              context: validated.context,
              onPhase: (phase) => updatePhase(id, phase),
              onEvent: (level, message) => addEvent(id, level, message),
            }),
          );

          if (Exit.isSuccess(exit)) {
            const reveal = yield* resolveRevealAfterSuccess(
              precheck,
              secretsInput,
            );
            yield* finishSuccess(id, exit.value, reveal);
            return;
          }
          if (Cause.hasInterruptsOnly(exit.cause)) {
            return;
          }
          yield* finishFailure(id, describeFailure(Cause.squash(exit.cause)));
        });
      };

      const finishDeletion = (
        id: string,
        outcome:
          | { readonly ok: true }
          | {
              readonly ok: false;
              readonly error: DeploymentErrorPayload;
            },
      ): Effect.Effect<void> =>
        Ref.update(stateRef, (state) => {
          const record = state.records.get(id);
          if (record === undefined) {
            return state;
          }
          const startedAt = record.deletion.startedAt;
          if (outcome.ok) {
            record.deletion = {
              state: "deleted",
              startedAt,
              finishedAt: now(),
            };
            appendEvent(record, "info", "Deletion completed");
          } else {
            record.deletion = {
              state: "failed",
              startedAt,
              finishedAt: now(),
              error: outcome.error,
            };
            appendEvent(
              record,
              "error",
              "Deletion failed: " + outcome.error.message,
            );
          }
          const activeDeletionId =
            state.activeDeletionId === id ? null : state.activeDeletionId;
          return {
            ...state,
            activeDeletionId,
            records: pruneFinished(
              state.records,
              state.activeId,
              activeDeletionId,
            ),
          };
        });

      const runDeletion = (
        id: string,
        deploymentIdentity: DeploymentIdentity,
        target: DeploymentTarget,
      ): Effect.Effect<void> => {
        const exit = Effect.exit(
          toolkit.delete({
            identity: deploymentIdentity,
            account: target.account,
            region: target.region,
            profile: target.profile,
          }),
        );
        return exit.pipe(
          Effect.flatMap((result) => {
            if (Exit.isSuccess(result)) {
              return finishDeletion(id, { ok: true });
            }
            if (Cause.hasInterruptsOnly(result.cause)) {
              return Effect.void;
            }
            const failure = describeDeletionFailure(Cause.squash(result.cause));
            return finishDeletion(id, {
              ok: false,
              error:
                failure.kind === undefined
                  ? { message: failure.message }
                  : { message: failure.message, kind: failure.kind },
            });
          }),
        );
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
            new ConnectorInvalidRequest({
              message: validation.failure,
              kind: "validation",
            }),
          );
        }
        const validated = validation.success;
        const createdAt = now();
        const record: DeploymentRecord = {
          identity: deploymentIdentity,
          target: {
            account: validated.account,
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
        appendEvent(record, "info", "Deployment queued");

        const conflict = yield* Ref.modify(
          stateRef,
          (
            state,
          ): readonly [
            { readonly message: string; readonly kind: string } | undefined,
            RegistryState,
          ] => {
            if (state.activeId !== null) {
              return [
                {
                  message: "A deployment is already queued or running",
                  kind: "active_deployment",
                },
                state,
              ];
            }
            if (state.activeDeletionId !== null) {
              return [
                {
                  message: "A deployment is being deleted",
                  kind: "active_deletion",
                },
                state,
              ];
            }
            const order = state.nextOrder;
            record.order = order;
            const records = new Map(state.records);
            records.set(deploymentIdentity.id, record);
            return [
              undefined,
              {
                records,
                activeId: deploymentIdentity.id,
                activeDeletionId: null,
                nextOrder: order + 1,
              },
            ];
          },
        );
        if (conflict !== undefined) {
          return yield* Effect.fail(new ConnectorConflict(conflict));
        }

        yield* Effect.forkIn(
          runDeployment(deploymentIdentity, validated),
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
          return yield* Effect.fail(
            new ConnectorNotFound({
              message: 'Deployment "' + id + '" was not found',
              kind: "deployment",
            }),
          );
        }
        return snapshotOf(record, afterSeq ?? 0);
      });

      const deleteDeployment = Effect.fn("DeploymentService.delete")(function* (
        id: string,
      ) {
        const decision = yield* Ref.modify(
          stateRef,
          (
            state,
          ): readonly [
            (
              | { readonly kind: "missing" }
              | {
                  readonly kind: "conflict";
                  readonly message: string;
                  readonly conflictKind: string;
                }
              | {
                  readonly kind: "started";
                  readonly identity: DeploymentIdentity;
                  readonly target: DeploymentTarget;
                  readonly snapshot: DeploymentSnapshot;
                }
            ),
            RegistryState,
          ] => {
            const record = state.records.get(id);
            if (record === undefined) {
              return [{ kind: "missing" }, state];
            }
            if (!isTerminal(record.status)) {
              return [
                {
                  kind: "conflict",
                  message:
                    "Only succeeded or failed deployments can be deleted",
                  conflictKind: "active_deployment",
                },
                state,
              ];
            }
            if (record.deletion.state === "deleting") {
              return [
                {
                  kind: "conflict",
                  message: "Deletion is already in progress",
                  conflictKind: "deletion_in_progress",
                },
                state,
              ];
            }
            if (record.deletion.state === "deleted") {
              return [
                {
                  kind: "conflict",
                  message: "Deployment was already deleted",
                  conflictKind: "already_deleted",
                },
                state,
              ];
            }
            if (state.activeId !== null || state.activeDeletionId !== null) {
              return [
                {
                  kind: "conflict",
                  message: "Another deployment or deletion is active",
                  conflictKind: "active_operation",
                },
                state,
              ];
            }
            record.deletion = {
              state: "deleting",
              startedAt: now(),
              finishedAt: null,
            };
            appendEvent(record, "info", "Deletion started");
            return [
              {
                kind: "started",
                identity: record.identity,
                target: record.target,
                snapshot: snapshotOf(record),
              },
              {
                ...state,
                activeDeletionId: id,
              },
            ];
          },
        );
        switch (decision.kind) {
          case "missing":
            return yield* Effect.fail(
              new ConnectorNotFound({
                message: 'Deployment "' + id + '" was not found',
                kind: "deployment",
              }),
            );
          case "conflict":
            return yield* Effect.fail(
              new ConnectorConflict({
                message: decision.message,
                kind: decision.conflictKind,
              }),
            );
          case "started":
            yield* Effect.forkIn(
              runDeletion(id, decision.identity, decision.target),
              scope,
            );
            return decision.snapshot;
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
              record.revealSlot = consumed.nextSlot;
              return [consumed.outcome, state];
            },
          );
          switch (outcome.kind) {
            case "missing":
              return yield* Effect.fail(
                new ConnectorNotFound({
                  message: 'Deployment "' + id + '" was not found',
                  kind: "deployment",
                }),
              );
            case "revealed":
              return { password: outcome.password };
            case "unavailable":
              return yield* Effect.fail(
                new ConnectorPasswordRevealUnavailable({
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
