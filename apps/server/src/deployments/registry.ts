import type {
  DeploymentDeletion,
  DeploymentError as DeploymentErrorPayload,
  DeploymentEvent,
  DeploymentEventLevel,
  DeploymentOutputs,
  DeploymentPhase,
  DeploymentSnapshot,
  DeploymentStatus,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import {
  MaxDeploymentEvents,
  sanitizeDeploymentEventMessage,
} from "./events.ts";
import type { DeploymentConflictKind } from "./errors.ts";
import type { DeploymentIdentity } from "./identity.ts";
import {
  consumeRevealSlot,
  InitialRevealSlot,
  passwordRevealOf,
  type RevealOutcome,
  type RevealResolution,
  type RevealSlot,
} from "./password-reveal.ts";

export const FinishedRetentionLimit = 20;
export const DeletedTombstoneRetentionLimit = 20;

export interface DeploymentTarget {
  readonly region: string;
  readonly profile: string | null;
}

export interface DeploymentRecord {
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

export interface ActiveOperation {
  readonly kind: "deployment" | "deletion";
  readonly id: string;
}

export interface RegistryState {
  readonly records: ReadonlyMap<string, DeploymentRecord>;
  readonly active: ActiveOperation | null;
  readonly nextOrder: number;
}

export interface ConflictDecision {
  readonly outcome: "conflict";
  readonly message: string;
  readonly conflictKind: DeploymentConflictKind;
}

export type CreateTransition =
  | {
      readonly outcome: "conflict";
      readonly decision: ConflictDecision;
      readonly state: RegistryState;
    }
  | {
      readonly outcome: "created";
      readonly record: DeploymentRecord;
      readonly state: RegistryState;
    };

export type DeleteTransition =
  | { readonly outcome: "missing"; readonly state: RegistryState }
  | {
      readonly outcome: "conflict";
      readonly decision: ConflictDecision;
      readonly state: RegistryState;
    }
  | {
      readonly outcome: "started";
      readonly identity: DeploymentIdentity;
      readonly target: DeploymentTarget;
      readonly record: DeploymentRecord;
      readonly state: RegistryState;
    };

export type RevealTransitionOutcome =
  | RevealOutcome
  | { readonly kind: "missing" };

export interface RevealTransition {
  readonly outcome: RevealTransitionOutcome;
  readonly state: RegistryState;
}

export type DeletionOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error: DeploymentErrorPayload;
    };

export interface FinishDeletionInput {
  readonly outcome: DeletionOutcome;
  readonly finishedAt: string;
  readonly timestamp: string;
}

export interface FinishSuccessInput {
  readonly outputs: DeploymentOutputs;
  readonly reveal: RevealResolution;
  readonly finishedAt: string;
  readonly succeededTimestamp: string;
  readonly revealTimestamp: string;
}

export interface FinishFailureInput {
  readonly error: DeploymentErrorPayload;
  readonly finishedAt: string;
  readonly timestamp: string;
}

export interface CreateDeploymentInput {
  readonly identity: DeploymentIdentity;
  readonly target: DeploymentTarget;
  readonly createdAt: string;
  readonly queuedTimestamp: string;
}

export interface DeleteDeploymentTiming {
  readonly startedAt: string;
  readonly timestamp: string;
}

export const initialRegistryState = (): RegistryState => ({
  records: new Map(),
  active: null,
  nextOrder: 0,
});

export const conflictDecision = (
  message: string,
  conflictKind: DeploymentConflictKind,
): ConflictDecision => ({
  outcome: "conflict",
  message,
  conflictKind,
});

export const isTerminal = (status: DeploymentStatus): boolean =>
  status === "succeeded" || status === "failed";

const deletionView = (deletion: DeploymentDeletion): DeploymentDeletion => {
  switch (deletion.state) {
    case "failed":
      return { ...deletion, error: { ...deletion.error } };
    default:
      return { ...deletion };
  }
};

export const NoDeletion: DeploymentDeletion = {
  state: "none",
  startedAt: null,
  finishedAt: null,
};

export const baseRecordView = (record: DeploymentRecord) => ({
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

export const snapshotOf = (
  record: DeploymentRecord,
  afterSeq = 0,
): DeploymentSnapshot => ({
  ...baseRecordView(record),
  events: record.events.filter((event) => event.seq > afterSeq),
  ...(record.outputs === undefined ? {} : { outputs: record.outputs }),
  ...(record.error === undefined ? {} : { error: record.error }),
  passwordReveal: passwordRevealOf(record.revealSlot),
});

export const listSummaries = (state: RegistryState): Array<DeploymentSummary> =>
  [...state.records.values()]
    .filter((record) => record.deletion.state !== "deleted")
    .sort((left, right) => right.order - left.order)
    .map(baseRecordView);

export const evictOldest = (
  records: ReadonlyArray<DeploymentRecord>,
  limit: number,
): ReadonlyArray<DeploymentRecord> =>
  records.length <= limit ? [] : records.slice(0, records.length - limit);

/**
 * Visible finished history and deleted tombstones have independent retention
 * limits, so hidden tombstones cannot evict visible finished Deployments.
 */
export const pruneFinished = (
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

export const appendEvent = (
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

export const replaceRecord = (
  state: RegistryState,
  record: DeploymentRecord,
): RegistryState => {
  const records = new Map(state.records);
  records.set(record.identity.id, record);
  return { ...state, records };
};

export const releaseActive = (
  state: RegistryState,
  operation: ActiveOperation,
): RegistryState =>
  state.active !== null &&
  state.active.kind === operation.kind &&
  state.active.id === operation.id
    ? { ...state, active: null }
    : state;

export const pruneState = (state: RegistryState): RegistryState => ({
  ...state,
  records: pruneFinished(state.records, state.active?.id ?? null),
});

export const createDeployment = (
  state: RegistryState,
  input: CreateDeploymentInput,
): CreateTransition => {
  if (state.active !== null) {
    return {
      outcome: "conflict",
      decision: conflictDecision(
        state.active.kind === "deployment"
          ? "A deployment is already queued or running."
          : "A deployment is being deleted.",
        "active_operation",
      ),
      state,
    };
  }
  const order = state.nextOrder;
  const record = appendEvent(
    {
      identity: input.identity,
      target: input.target,
      status: "queued",
      phase: "queued",
      createdAt: input.createdAt,
      startedAt: null,
      finishedAt: null,
      events: [],
      lastSeq: 0,
      truncated: false,
      order,
      deletion: NoDeletion,
      revealSlot: InitialRevealSlot,
    },
    "info",
    "Deployment queued",
    input.queuedTimestamp,
  );
  const records = new Map(state.records);
  records.set(record.identity.id, record);
  return {
    outcome: "created",
    record,
    state: {
      records,
      active: { kind: "deployment", id: record.identity.id },
      nextOrder: order + 1,
    },
  };
};

export const deleteDeployment = (
  state: RegistryState,
  id: string,
  timing: DeleteDeploymentTiming,
): DeleteTransition => {
  const record = state.records.get(id);
  if (record === undefined) {
    return { outcome: "missing", state };
  }
  if (!isTerminal(record.status)) {
    return {
      outcome: "conflict",
      decision: conflictDecision(
        "Only succeeded or failed deployments can be deleted.",
        "deployment_not_deletable",
      ),
      state,
    };
  }
  if (record.deletion.state === "deleting") {
    return {
      outcome: "conflict",
      decision: conflictDecision(
        "Deletion is already in progress.",
        "deletion_in_progress",
      ),
      state,
    };
  }
  if (record.deletion.state === "deleted") {
    return {
      outcome: "conflict",
      decision: conflictDecision(
        "Deployment was already deleted.",
        "already_deleted",
      ),
      state,
    };
  }
  if (state.active !== null) {
    return {
      outcome: "conflict",
      decision: conflictDecision(
        "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
        "active_operation",
      ),
      state,
    };
  }
  const nextRecord = appendEvent(
    {
      ...record,
      deletion: {
        state: "deleting",
        startedAt: timing.startedAt,
        finishedAt: null,
      },
    },
    "info",
    "Deletion started",
    timing.timestamp,
  );
  return {
    outcome: "started",
    identity: record.identity,
    target: record.target,
    record: nextRecord,
    state: {
      ...replaceRecord(state, nextRecord),
      active: { kind: "deletion", id },
    },
  };
};

export const revealDeploymentPassword = (
  state: RegistryState,
  id: string,
): RevealTransition => {
  const record = state.records.get(id);
  if (record === undefined) {
    return { outcome: { kind: "missing" }, state };
  }
  const consumed = consumeRevealSlot(record.revealSlot);
  if (consumed.nextSlot === record.revealSlot) {
    return { outcome: consumed.outcome, state };
  }
  return {
    outcome: consumed.outcome,
    state: replaceRecord(state, {
      ...record,
      revealSlot: consumed.nextSlot,
    }),
  };
};

export const startDeployment = (
  state: RegistryState,
  id: string,
  startedAt: string,
  timestamp: string,
): RegistryState => {
  const record = state.records.get(id);
  if (record === undefined || record.status !== "queued") {
    return state;
  }
  const next = appendEvent(
    { ...record, status: "running", startedAt },
    "info",
    "Deployment started",
    timestamp,
  );
  return replaceRecord(state, next);
};

export const updateDeploymentPhase = (
  state: RegistryState,
  id: string,
  phase: DeploymentPhase,
  timestamp: string,
): RegistryState => {
  const record = state.records.get(id);
  if (
    record === undefined ||
    isTerminal(record.status) ||
    record.phase === phase
  ) {
    return state;
  }
  const next = appendEvent(
    { ...record, phase },
    "info",
    "Phase: " + phase,
    timestamp,
  );
  return replaceRecord(state, next);
};

export const appendDeploymentEvent = (
  state: RegistryState,
  id: string,
  level: DeploymentEventLevel,
  message: string,
  timestamp: string,
): RegistryState => {
  const record = state.records.get(id);
  if (record === undefined || isTerminal(record.status)) {
    return state;
  }
  return replaceRecord(state, appendEvent(record, level, message, timestamp));
};

export const finishDeploymentSuccess = (
  state: RegistryState,
  id: string,
  input: FinishSuccessInput,
): RegistryState => {
  const record = state.records.get(id);
  if (record === undefined || isTerminal(record.status)) {
    return state;
  }
  const staged: DeploymentRecord = {
    ...record,
    status: "succeeded",
    outputs: input.outputs,
    finishedAt: input.finishedAt,
    revealSlot: input.reveal.slot,
  };
  const succeeded = appendEvent(
    staged,
    "info",
    "Deployment succeeded",
    input.succeededTimestamp,
  );
  const next = appendEvent(
    succeeded,
    input.reveal.eventLevel,
    input.reveal.eventMessage,
    input.revealTimestamp,
  );
  return pruneState(
    releaseActive(replaceRecord(state, next), {
      kind: "deployment",
      id,
    }),
  );
};

export const finishDeploymentFailure = (
  state: RegistryState,
  id: string,
  input: FinishFailureInput,
): RegistryState => {
  const record = state.records.get(id);
  if (record === undefined || isTerminal(record.status)) {
    return state;
  }
  const failed: DeploymentRecord = {
    ...record,
    status: "failed",
    error: input.error,
    finishedAt: input.finishedAt,
    revealSlot: InitialRevealSlot,
  };
  const next = appendEvent(
    failed,
    "error",
    input.error.message,
    input.timestamp,
  );
  return pruneState(
    releaseActive(replaceRecord(state, next), {
      kind: "deployment",
      id,
    }),
  );
};

export const finishDeploymentDeletion = (
  state: RegistryState,
  id: string,
  input: FinishDeletionInput,
): RegistryState => {
  const record = state.records.get(id);
  if (record === undefined || record.deletion.state !== "deleting") {
    return state;
  }
  const startedAt = record.deletion.startedAt;
  if (input.outcome.ok) {
    const nextRecord = appendEvent(
      {
        ...record,
        deletion: {
          state: "deleted",
          startedAt,
          finishedAt: input.finishedAt,
        },
      },
      "info",
      "Deletion completed",
      input.timestamp,
    );
    return pruneState(
      releaseActive(replaceRecord(state, nextRecord), {
        kind: "deletion",
        id,
      }),
    );
  }
  const nextRecord = appendEvent(
    {
      ...record,
      deletion: {
        state: "failed",
        startedAt,
        finishedAt: input.finishedAt,
        error: input.outcome.error,
      },
    },
    "error",
    "Deletion failed: " + input.outcome.error.message,
    input.timestamp,
  );
  return pruneState(
    releaseActive(replaceRecord(state, nextRecord), {
      kind: "deletion",
      id,
    }),
  );
};
