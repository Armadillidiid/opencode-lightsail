import { Cause, Context, Effect, Exit, Layer, Ref, Result } from "effect";
import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
  DeploymentErrorKind,
  type AwsIdentity,
  type ConnectorConflictKind,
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
const DeletedTombstoneRetentionLimit = 20;

interface DeploymentTarget {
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
  readonly status: DeploymentStatus;
  readonly phase: DeploymentPhase;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly events: ReadonlyArray<DeploymentEvent>;
  readonly lastSeq: number;
  readonly truncated: boolean;
  readonly order: number;
  readonly outputs?: DeploymentOutputs;
  readonly error?: DeploymentErrorPayload;
  readonly deletion: DeploymentDeletion;
  /**
   * In-memory only. Never copied verbatim into snapshots, summaries, events,
   * logs, or persisted storage. Snapshots derive only its non-secret shape.
   */
  readonly revealSlot: RevealSlot;
}

interface ActiveOperation {
  readonly kind: "deployment" | "deletion";
  readonly id: string;
}

interface RegistryState {
  readonly records: ReadonlyMap<string, DeploymentRecord>;
  readonly active: ActiveOperation | null;
  readonly nextOrder: number;
}

interface ConflictDecision {
  readonly outcome: "conflict";
  readonly message: string;
  readonly conflictKind: ConnectorConflictKind;
}

type CreateDecision = ConflictDecision | undefined;

type DeleteDecision =
  | { readonly outcome: "missing" }
  | ConflictDecision
  | {
      readonly outcome: "started";
      readonly identity: DeploymentIdentity;
      readonly target: DeploymentTarget;
    };

const conflictDecision = (
  message: string,
  conflictKind: ConnectorConflictKind,
): ConflictDecision => ({
  outcome: "conflict",
  message,
  conflictKind,
});

const notFound = (id: string): ConnectorNotFound =>
  new ConnectorNotFound({
    message: 'Deployment "' + id + '" was not found',
    kind: "deployment",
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

const deletionView = (deletion: DeploymentDeletion): DeploymentDeletion => {
  switch (deletion.state) {
    case "failed":
      return { ...deletion, error: { ...deletion.error } };
    default:
      return { ...deletion };
  }
};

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

const evictOldest = (
  records: ReadonlyArray<DeploymentRecord>,
  limit: number,
): ReadonlyArray<DeploymentRecord> =>
  records.length <= limit ? [] : records.slice(0, records.length - limit);

/**
 * Visible finished history and deleted tombstones have independent retention
 * limits, so hidden tombstones cannot evict visible finished Deployments.
 */
const pruneFinished = (
  records: ReadonlyMap<string, DeploymentRecord>,
  activeId: string | null,
): ReadonlyMap<string, DeploymentRecord> => {
  const candidates = [...records.values()]
    .filter((record) => record.identity.id !== activeId)
    .sort((left, right) => left.order - right.order);
  const tombstones = candidates.filter(
    (record) => record.deletion.state === "deleted",
  );
  const finished = candidates.filter(
    (record) =>
      isTerminal(record.status) && record.deletion.state !== "deleted",
  );
  const evicted = [
    ...evictOldest(finished, FinishedRetentionLimit),
    ...evictOldest(tombstones, DeletedTombstoneRetentionLimit),
  ];
  if (evicted.length === 0) {
    return records;
  }
  const next = new Map(records);
  for (const record of evicted) {
    next.delete(record.identity.id);
  }
  return next;
};

const appendEventToRecord = (
  record: DeploymentRecord,
  level: DeploymentEventLevel,
  message: string,
  timestamp: string,
): DeploymentRecord => {
  const event: DeploymentEvent = {
    seq: record.lastSeq + 1,
    timestamp,
    level,
    message: sanitizeDeploymentEventMessage(message),
  };
  const appended = [...record.events, event];
  const overflow = appended.length > MaxDeploymentEvents;
  const events = overflow
    ? appended.slice(appended.length - MaxDeploymentEvents)
    : appended;
  return {
    ...record,
    lastSeq: event.seq,
    events,
    truncated: record.truncated || overflow,
  };
};

const replaceRecord = (
  state: RegistryState,
  record: DeploymentRecord,
): RegistryState => {
  const records = new Map(state.records);
  records.set(record.identity.id, record);
  return { ...state, records };
};

const releaseActive = (
  state: RegistryState,
  operation: ActiveOperation,
): RegistryState =>
  state.active !== null &&
  state.active.kind === operation.kind &&
  state.active.id === operation.id
    ? { ...state, active: null }
    : state;

const pruneState = (state: RegistryState): RegistryState => ({
  ...state,
  records: pruneFinished(state.records, state.active?.id ?? null),
});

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

const describeDeletionFailure = (error: unknown): DeploymentErrorPayload => {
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

      const updatePhase = (
        id: string,
        phase: DeploymentPhase,
      ): Effect.Effect<void> =>
        updateRecord(id, (record) => {
          if (isTerminal(record.status) || record.phase === phase) {
            return record;
          }
          return appendEventToRecord(
            { ...record, phase },
            "info",
            "Phase: " + phase,
            now(),
          );
        });

      const addEvent = (
        id: string,
        level: DeploymentEventLevel,
        message: string,
      ): Effect.Effect<void> =>
        updateRecord(id, (record) => {
          if (isTerminal(record.status)) {
            return record;
          }
          return appendEventToRecord(record, level, message, now());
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

      const finishSuccess = (
        id: string,
        outputs: DeploymentOutputs,
        reveal: RevealResolution,
      ): Effect.Effect<void> =>
        finishRecord(id, (record) => {
          const staged: DeploymentRecord = {
            ...record,
            status: "succeeded",
            outputs,
            finishedAt: now(),
            revealSlot: reveal.slot,
          };
          const succeeded = appendEventToRecord(
            staged,
            "info",
            "Deployment succeeded",
            now(),
          );
          return appendEventToRecord(
            succeeded,
            reveal.eventLevel,
            reveal.eventMessage,
            now(),
          );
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
          const failed: DeploymentRecord = {
            ...record,
            status: "failed",
            error:
              failure.kind === undefined
                ? { message }
                : { message, kind: failure.kind },
            finishedAt: now(),
            revealSlot: InitialRevealSlot,
          };
          return appendEventToRecord(failed, "error", message, now());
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
            if (record.status !== "queued") {
              return record;
            }
            const running: DeploymentRecord = {
              ...record,
              status: "running",
              startedAt: now(),
            };
            return appendEventToRecord(
              running,
              "info",
              "Deployment started",
              now(),
            );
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
          if (record === undefined || record.deletion.state !== "deleting") {
            return state;
          }
          const finishedAt = now();
          if (outcome.ok) {
            const nextRecord = appendEventToRecord(
              {
                ...record,
                deletion: {
                  state: "deleted",
                  startedAt: record.deletion.startedAt,
                  finishedAt,
                },
              },
              "info",
              "Deletion completed",
              now(),
            );
            return pruneState(
              releaseActive(replaceRecord(state, nextRecord), {
                kind: "deletion",
                id,
              }),
            );
          }
          const nextRecord = appendEventToRecord(
            {
              ...record,
              deletion: {
                state: "failed",
                startedAt: record.deletion.startedAt,
                finishedAt,
                error: outcome.error,
              },
            },
            "error",
            "Deletion failed: " + outcome.error.message,
            now(),
          );
          return pruneState(
            releaseActive(replaceRecord(state, nextRecord), {
              kind: "deletion",
              id,
            }),
          );
        });

      const runDeletion = (
        id: string,
        deploymentIdentity: DeploymentIdentity,
        target: DeploymentTarget,
      ): Effect.Effect<void> => {
        const exit = Effect.exit(
          toolkit.delete({
            identity: deploymentIdentity,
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
            return finishDeletion(id, {
              ok: false,
              error: describeDeletionFailure(Cause.squash(result.cause)),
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
            new ConnectorConflict({
              message: conflict.message,
              kind: conflict.conflictKind,
            }),
          );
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
          return yield* Effect.fail(notFound(id));
        }
        return snapshotOf(record, afterSeq ?? 0);
      });

      const deleteDeployment = Effect.fn("DeploymentService.delete")(function* (
        id: string,
      ) {
        const decision = yield* Ref.modify(
          stateRef,
          (state): readonly [DeleteDecision, RegistryState] => {
            const record = state.records.get(id);
            if (record === undefined) {
              return [{ outcome: "missing" }, state];
            }
            if (!isTerminal(record.status)) {
              return [
                conflictDecision(
                  "Only succeeded or failed deployments can be deleted.",
                  "deployment_not_deletable",
                ),
                state,
              ];
            }
            if (record.deletion.state === "deleting") {
              return [
                conflictDecision(
                  "Deletion is already in progress.",
                  "deletion_in_progress",
                ),
                state,
              ];
            }
            if (record.deletion.state === "deleted") {
              return [
                conflictDecision(
                  "Deployment was already deleted.",
                  "already_deleted",
                ),
                state,
              ];
            }
            if (state.active !== null) {
              return [
                conflictDecision(
                  "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
                  "active_operation",
                ),
                state,
              ];
            }
            const startedAt = now();
            const nextRecord = appendEventToRecord(
              {
                ...record,
                deletion: {
                  state: "deleting",
                  startedAt,
                  finishedAt: null,
                },
              },
              "info",
              "Deletion started",
              now(),
            );
            return [
              {
                outcome: "started",
                identity: record.identity,
                target: record.target,
              },
              {
                ...replaceRecord(state, nextRecord),
                active: { kind: "deletion", id },
              },
            ];
          },
        );
        switch (decision.outcome) {
          case "missing":
            return yield* Effect.fail(notFound(id));
          case "conflict":
            return yield* Effect.fail(
              new ConnectorConflict({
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
              runDeletion(id, decision.identity, decision.target),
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
