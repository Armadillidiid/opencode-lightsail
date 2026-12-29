import type {
  DeploymentEvent,
  DeploymentSnapshot,
  DeploymentStatus,
} from "@opencode-bazook/contracts";
import { describeDeploymentError } from "./deployment-submit.ts";

export const DeploymentPollIntervalMs = 1000;

// Must stay aligned with the server's terminal Deployment statuses.
export const isTerminalDeploymentStatus = (status: DeploymentStatus): boolean =>
  status === "succeeded" || status === "failed";

export const mergeDeploymentEvents = (
  previous: ReadonlyArray<DeploymentEvent>,
  incoming: ReadonlyArray<DeploymentEvent>,
): ReadonlyArray<DeploymentEvent> => {
  const bySeq = new Map<number, DeploymentEvent>();
  for (const event of previous) {
    bySeq.set(event.seq, event);
  }
  for (const event of incoming) {
    if (!bySeq.has(event.seq)) {
      bySeq.set(event.seq, event);
    }
  }
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
};

export const mergeDeploymentSnapshot = (
  previous: DeploymentSnapshot | undefined,
  incoming: DeploymentSnapshot,
): DeploymentSnapshot => {
  const events = mergeDeploymentEvents(previous?.events ?? [], incoming.events);
  const lastSeq = Math.max(
    previous?.lastSeq ?? 0,
    incoming.lastSeq,
    events.at(-1)?.seq ?? 0,
  );
  const outputs = incoming.outputs ?? previous?.outputs;
  const error = incoming.error ?? previous?.error;
  return {
    id: incoming.id,
    stackId: incoming.stackId,
    status: incoming.status,
    phase: incoming.phase,
    createdAt: incoming.createdAt,
    startedAt: incoming.startedAt,
    finishedAt: incoming.finishedAt,
    lastSeq,
    truncated: (previous?.truncated ?? false) || incoming.truncated,
    events,
    ...(outputs === undefined ? {} : { outputs }),
    ...(error === undefined ? {} : { error }),
    passwordReveal: incoming.passwordReveal,
    deletion: incoming.deletion,
  };
};

export const isDeploymentPollingComplete = (
  snapshot: DeploymentSnapshot,
): boolean =>
  isTerminalDeploymentStatus(snapshot.status) &&
  snapshot.deletion.state !== "deleting";

export interface DeploymentProgressState {
  readonly snapshot: DeploymentSnapshot | undefined;
  readonly loading: boolean;
  readonly polling: boolean;
  readonly requestError: string | undefined;
}

export const initialDeploymentProgressState: DeploymentProgressState = {
  snapshot: undefined,
  loading: true,
  polling: false,
  requestError: undefined,
};

export interface DeploymentPollingRequest {
  readonly id: string;
  readonly afterSeq: number;
}

export type FetchDeploymentSnapshot = (
  request: DeploymentPollingRequest,
) => Promise<DeploymentSnapshot>;

export interface DeploymentPollingTimers {
  setTimeout(callback: () => void, intervalMs: number): () => void;
}

export const browserDeploymentPollingTimers: DeploymentPollingTimers = {
  setTimeout: (callback, intervalMs) => {
    const handle = globalThis.setTimeout(callback, intervalMs);
    return () => {
      globalThis.clearTimeout(handle);
    };
  },
};

export interface DeploymentPollingOptions {
  readonly id: string;
  readonly fetchSnapshot: FetchDeploymentSnapshot;
  readonly onUpdate: (state: DeploymentProgressState) => void;
  readonly describeError?: (error: unknown) => string;
  readonly intervalMs?: number;
  readonly timers?: DeploymentPollingTimers;
}

export interface DeploymentPolling {
  readonly start: () => void;
  readonly stop: () => void;
}

/**
 * Owns the deployment snapshot polling lifecycle. Requests are serialized and
 * advance the event cursor with each response. Polling stops on terminal
 * state, request failure, or explicit stop (unmount/Connector disconnect), and
 * stopped controllers never publish late responses.
 */
export const createDeploymentPolling = (
  options: DeploymentPollingOptions,
): DeploymentPolling => {
  const timers = options.timers ?? browserDeploymentPollingTimers;
  const intervalMs = options.intervalMs ?? DeploymentPollIntervalMs;
  const describeError = options.describeError ?? describeDeploymentError;
  let phase: "idle" | "active" | "stopped" = "idle";
  let cancelScheduled: (() => void) | undefined;
  let cursor = 0;
  let snapshot: DeploymentSnapshot | undefined;
  const isActive = (): boolean => phase === "active";

  const publish = (state: DeploymentProgressState) => {
    if (phase !== "stopped") {
      options.onUpdate(state);
    }
  };

  const schedule = () => {
    if (!isActive()) {
      return;
    }
    cancelScheduled = timers.setTimeout(() => {
      cancelScheduled = undefined;
      void poll();
    }, intervalMs);
  };

  const poll = async (): Promise<void> => {
    if (!isActive()) {
      return;
    }
    let incoming: DeploymentSnapshot;
    try {
      incoming = await options.fetchSnapshot({
        id: options.id,
        afterSeq: cursor,
      });
    } catch (error) {
      if (!isActive()) {
        return;
      }
      publish({
        snapshot,
        loading: false,
        polling: false,
        requestError: describeError(error),
      });
      return;
    }
    if (!isActive()) {
      return;
    }
    snapshot = mergeDeploymentSnapshot(snapshot, incoming);
    cursor = snapshot.lastSeq;
    const complete = isDeploymentPollingComplete(snapshot);
    publish({
      snapshot,
      loading: false,
      polling: !complete,
      requestError: undefined,
    });
    if (!complete) {
      schedule();
    }
  };

  const start = () => {
    if (phase !== "idle") {
      return;
    }
    phase = "active";
    void poll();
  };

  const stop = () => {
    phase = "stopped";
    if (cancelScheduled !== undefined) {
      cancelScheduled();
      cancelScheduled = undefined;
    }
  };

  return { start, stop };
};
