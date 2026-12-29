import type {
  DeploymentDeletion,
  DeploymentError,
  DeploymentEvent,
  DeploymentEventLevel,
  DeploymentOutputs,
  DeploymentPhase,
  DeploymentStatus,
} from "@opencode-bazook/contracts";
import {
  MaxDeploymentEvents,
  sanitizeDeploymentEventMessage,
} from "./events.ts";
import type { DeploymentIdentity } from "./identity.ts";
import type { RevealSlot } from "./password-reveal.ts";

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
  readonly error?: DeploymentError;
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

export const NoDeletion: DeploymentDeletion = {
  state: "none",
  startedAt: null,
  finishedAt: null,
};

export const isTerminal = (status: DeploymentStatus): boolean =>
  status === "succeeded" || status === "failed";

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

export const appendEventToRecord = (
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
