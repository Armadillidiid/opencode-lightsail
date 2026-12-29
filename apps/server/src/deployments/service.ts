import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Result,
} from "effect";
import {
  ConnectorConflict,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  type DeploymentCreated,
  type DeploymentError as DeploymentErrorPayload,
  type DeploymentEvent,
  type DeploymentEventLevel,
  type DeploymentOutputs,
  type DeploymentPhase,
  type DeploymentRequest,
  type DeploymentSnapshot,
  type DeploymentSummary,
  type AwsIdentity,
  type DeploymentStatus,
} from "@opencode-bazook/contracts";
import { redactLogText } from "../http/logging.ts";
import {
  CdkToolkit,
  CdkToolkitError,
  createCdkToolkitAdapter,
  type CdkToolkitAdapter,
} from "./cdk-toolkit.ts";
import {
  MaxDeploymentEvents,
  sanitizeDeploymentEventMessage,
} from "./events.ts";
import { validateDeploymentRequest } from "./request.ts";

const FinishedRetentionLimit = 20;

interface DeploymentRecord {
  readonly id: string;
  readonly stackId: string;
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
}

interface RegistryState {
  readonly records: ReadonlyMap<string, DeploymentRecord>;
  activeId: string | null;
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
  ) => Effect.Effect<
    DeploymentSnapshot,
    ConnectorInvalidRequest | ConnectorNotFound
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
  readonly toolkit?: CdkToolkitAdapter;
}

const isTerminal = (status: DeploymentStatus): boolean =>
  status === "succeeded" || status === "failed";

const snapshotOf = (
  record: DeploymentRecord,
  afterSeq = 0,
): DeploymentSnapshot => ({
  id: record.id,
  stackId: record.stackId,
  status: record.status,
  phase: record.phase,
  createdAt: record.createdAt,
  startedAt: record.startedAt,
  finishedAt: record.finishedAt,
  lastSeq: record.lastSeq,
  truncated: record.truncated,
  events: record.events
    .filter((event) => event.seq > afterSeq)
    .map((event) => ({
      seq: event.seq,
      timestamp: event.timestamp,
      level: event.level,
      message: event.message,
    })),
  ...(record.outputs === undefined
    ? {}
    : {
        outputs: {
          PublicIp: record.outputs.PublicIp,
          BucketName: record.outputs.BucketName,
          Hostname: record.outputs.Hostname,
          InstanceName: record.outputs.InstanceName,
          OpenCodeUrl: record.outputs.OpenCodeUrl,
        },
      }),
  ...(record.error === undefined
    ? {}
    : {
        error:
          record.error.kind === undefined
            ? { message: record.error.message }
            : { message: record.error.message, kind: record.error.kind },
      }),
});

const summaryOf = (record: DeploymentRecord): DeploymentSummary => ({
  id: record.id,
  stackId: record.stackId,
  status: record.status,
  phase: record.phase,
  createdAt: record.createdAt,
  startedAt: record.startedAt,
  finishedAt: record.finishedAt,
  lastSeq: record.lastSeq,
  truncated: record.truncated,
});

const isValidAfterSeq = (afterSeq: number): boolean =>
  Number.isInteger(afterSeq) &&
  afterSeq >= 0 &&
  afterSeq <= Number.MAX_SAFE_INTEGER;

const pruneFinished = (
  records: ReadonlyMap<string, DeploymentRecord>,
  activeId: string | null,
): ReadonlyMap<string, DeploymentRecord> => {
  const finished = [...records.values()]
    .filter((record) => isTerminal(record.status) && record.id !== activeId)
    .sort((left, right) => left.order - right.order);
  if (finished.length <= FinishedRetentionLimit) {
    return records;
  }
  const evicted = finished.slice(0, finished.length - FinishedRetentionLimit);
  const next = new Map(records);
  for (const record of evicted) {
    next.delete(record.id);
  }
  return next;
};

const describeFailure = (
  error: unknown,
): { readonly message: string; readonly kind?: string } => {
  if (error instanceof CdkToolkitError) {
    return { message: error.message, kind: error.kind };
  }
  if (error instanceof Error) {
    const kind =
      "kind" in error && typeof error.kind === "string"
        ? error.kind
        : undefined;
    return kind === undefined
      ? { message: error.message }
      : { message: error.message, kind };
  }
  return { message: String(error) };
};

export const makeDeploymentServiceLive = (
  options: DeploymentServiceOptions = {},
): Layer.Layer<DeploymentService> => {
  const now = options.now ?? (() => new Date().toISOString());
  const makeId = options.makeId ?? (() => crypto.randomUUID());

  return Layer.effect(
    DeploymentService,
    Effect.gen(function* () {
      let toolkit = options.toolkit;
      if (toolkit === undefined) {
        const providedToolkit = yield* Effect.serviceOption(CdkToolkit);
        toolkit =
          Option.getOrUndefined(providedToolkit) ?? createCdkToolkitAdapter();
      }
      const scope = yield* Effect.scope;
      const stateRef = yield* Ref.make<RegistryState>({
        records: new Map(),
        activeId: null,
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
            records: pruneFinished(state.records, activeId),
          };
        });

      const finishSuccess = (
        id: string,
        outputs: DeploymentOutputs,
      ): Effect.Effect<void> =>
        finishRecord(id, (record) => {
          record.status = "succeeded";
          record.outputs = outputs;
          record.finishedAt = now();
          appendEvent(record, "info", "Deployment succeeded");
        });

      const finishFailure = (
        id: string,
        failure: { readonly message: string; readonly kind?: string },
      ): Effect.Effect<void> => {
        const message = redactLogText(failure.message);
        return finishRecord(id, (record) => {
          record.status = "failed";
          record.error =
            failure.kind === undefined
              ? { message }
              : { message, kind: failure.kind };
          record.finishedAt = now();
          appendEvent(record, "error", message);
        });
      };

      const runDeployment = (
        id: string,
        stackId: string,
        validated: ReturnType<
          typeof validateDeploymentRequest
        > extends Result.Result<infer Success, string>
          ? Success
          : never,
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          yield* updateRecord(id, (record) => {
            if (record.status !== "queued") return;
            record.status = "running";
            record.startedAt = now();
            appendEvent(record, "info", "Deployment started");
          });

          const exit = yield* Effect.exit(
            toolkit.deploy({
              stackId,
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
            yield* finishSuccess(id, exit.value);
            return;
          }
          if (Cause.hasInterruptsOnly(exit.cause)) {
            return;
          }
          yield* finishFailure(id, describeFailure(Cause.squash(exit.cause)));
        });

      const create = Effect.fn("DeploymentService.create")(function* (
        request: DeploymentRequest,
        identity: AwsIdentity,
      ) {
        const validation = validateDeploymentRequest(request, identity);
        if (Result.isFailure(validation)) {
          return yield* Effect.fail(
            new ConnectorInvalidRequest({
              message: validation.failure,
              kind: "validation",
            }),
          );
        }
        const validated = validation.success;
        const id = makeId();
        const createdAt = now();
        const record: DeploymentRecord = {
          id,
          stackId: validated.stackId,
          status: "queued",
          phase: "queued",
          createdAt,
          startedAt: null,
          finishedAt: null,
          events: [],
          lastSeq: 0,
          truncated: false,
          order: 0,
        };
        appendEvent(record, "info", "Deployment queued");

        const inserted = yield* Ref.modify(stateRef, (state) => {
          if (state.activeId !== null) {
            return [false, state] as const;
          }
          const order = state.nextOrder;
          record.order = order;
          const records = new Map(state.records);
          records.set(id, record);
          return [
            true,
            { records, activeId: id, nextOrder: order + 1 },
          ] as const;
        });
        if (!inserted) {
          return yield* Effect.fail(
            new ConnectorConflict({
              message: "A deployment is already queued or running",
              kind: "active_deployment",
            }),
          );
        }

        yield* Effect.forkIn(
          runDeployment(id, validated.stackId, validated),
          scope,
        );
        return { id };
      });

      const list = Effect.fn("DeploymentService.list")(function* () {
        const state = yield* Ref.get(stateRef);
        return [...state.records.values()]
          .sort((left, right) => right.order - left.order)
          .map(summaryOf);
      });

      const get = Effect.fn("DeploymentService.get")(function* (
        id: string,
        options: DeploymentGetOptions = {},
      ) {
        const afterSeq = options.afterSeq;
        if (afterSeq !== undefined && !isValidAfterSeq(afterSeq)) {
          return yield* Effect.fail(
            new ConnectorInvalidRequest({
              message:
                "Query parameter afterSeq must be a non-negative integer",
              kind: "afterSeq",
            }),
          );
        }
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

      return { create, get, list };
    }),
  );
};

export const DeploymentServiceLive: Layer.Layer<DeploymentService> =
  makeDeploymentServiceLive();
