import type {
  DeploymentEvent,
  DeploymentOutputs,
  DeploymentPhase,
  DeploymentSnapshot,
  DeploymentStatus,
} from "@opencode-bazook/contracts";
import { describeDeploymentError } from "./deployment-form.ts";

export const DeploymentPollIntervalMs = 1000;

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
    ...events.map((event) => event.seq),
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
  };
};

export const deploymentStatusLabel = (status: DeploymentStatus): string => {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "succeeded":
      return "Succeeded";
    case "failed":
      return "Failed";
  }
};

export const deploymentPhaseLabel = (phase: DeploymentPhase): string => {
  switch (phase) {
    case "queued":
      return "Queued";
    case "bootstrapping":
      return "Bootstrapping";
    case "synthesizing":
      return "Synthesizing";
    case "deploying":
      return "Deploying";
    case "finalizing":
      return "Finalizing";
  }
};

export const safeDeploymentUrl = (value: string): string | undefined => {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return value;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

export interface DeploymentOutputEntry {
  readonly key: keyof DeploymentOutputs;
  readonly label: string;
  readonly value: string;
  readonly href?: string;
}

export const deploymentOutputEntries = (
  outputs: DeploymentOutputs,
): ReadonlyArray<DeploymentOutputEntry> => {
  const openCodeHref = safeDeploymentUrl(outputs.OpenCodeUrl);
  return [
    {
      key: "OpenCodeUrl",
      label: "OpenCode URL",
      value: outputs.OpenCodeUrl,
      ...(openCodeHref === undefined ? {} : { href: openCodeHref }),
    },
    { key: "PublicIp", label: "Public IP", value: outputs.PublicIp },
    { key: "Hostname", label: "Hostname", value: outputs.Hostname },
    {
      key: "InstanceName",
      label: "Instance name",
      value: outputs.InstanceName,
    },
    { key: "BucketName", label: "Bucket name", value: outputs.BucketName },
  ];
};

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
  let stopped = false;
  let started = false;
  let cancelScheduled: (() => void) | undefined;
  let cursor = 0;
  let snapshot: DeploymentSnapshot | undefined;
  const isStopped = (): boolean => stopped;

  const publish = (state: DeploymentProgressState) => {
    if (!isStopped()) {
      options.onUpdate(state);
    }
  };

  const schedule = () => {
    if (isStopped()) {
      return;
    }
    cancelScheduled = timers.setTimeout(() => {
      cancelScheduled = undefined;
      void poll();
    }, intervalMs);
  };

  const poll = async (): Promise<void> => {
    if (isStopped()) {
      return;
    }
    let incoming: DeploymentSnapshot;
    try {
      incoming = await options.fetchSnapshot({
        id: options.id,
        afterSeq: cursor,
      });
    } catch (error) {
      if (isStopped()) {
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
    if (isStopped()) {
      return;
    }
    snapshot = mergeDeploymentSnapshot(snapshot, incoming);
    cursor = snapshot.lastSeq;
    const terminal = isTerminalDeploymentStatus(snapshot.status);
    publish({
      snapshot,
      loading: false,
      polling: !terminal,
      requestError: undefined,
    });
    if (!terminal) {
      schedule();
    }
  };

  const start = () => {
    if (started || stopped) {
      return;
    }
    started = true;
    void poll();
  };

  const stop = () => {
    stopped = true;
    if (cancelScheduled !== undefined) {
      cancelScheduled();
      cancelScheduled = undefined;
    }
  };

  return { start, stop };
};
