import type {
  DeploymentDeletion,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import { Cause, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { describeDeploymentError } from "./deployment-submit.ts";

export const DeploymentListPollIntervalMs = 1000;

export interface DeploymentListTimers {
  setInterval(callback: () => void, intervalMs: number): () => void;
}

export const browserDeploymentListTimers: DeploymentListTimers = {
  setInterval: (callback, intervalMs) => {
    const handle = globalThis.setInterval(callback, intervalMs);
    return () => {
      globalThis.clearInterval(handle);
    };
  },
};

export interface DeploymentListState {
  readonly deployments: ReadonlyArray<DeploymentSummary> | undefined;
  readonly loading: boolean;
  readonly requestError: string | undefined;
}

export const initialDeploymentListState: DeploymentListState = {
  deployments: undefined,
  loading: true,
  requestError: undefined,
};

const createdAtMillis = (summary: DeploymentSummary): number => {
  const timestamp = Date.parse(summary.createdAt);
  return Number.isNaN(timestamp) ? Number.NEGATIVE_INFINITY : timestamp;
};

export const sortDeploymentSummaries = (
  deployments: ReadonlyArray<DeploymentSummary>,
): ReadonlyArray<DeploymentSummary> =>
  [...deployments].sort(
    (left, right) => createdAtMillis(right) - createdAtMillis(left),
  );

const withDeletion = (
  summary: DeploymentSummary,
  deletion: DeploymentDeletion,
): DeploymentSummary => ({
  id: summary.id,
  stackId: summary.stackId,
  status: summary.status,
  phase: summary.phase,
  createdAt: summary.createdAt,
  startedAt: summary.startedAt,
  finishedAt: summary.finishedAt,
  lastSeq: summary.lastSeq,
  truncated: summary.truncated,
  deletion,
});

const deletionOverrideSettled = (
  current: DeploymentDeletion,
  override: DeploymentDeletion,
): boolean =>
  current.state !== "none" && current.startedAt === override.startedAt;

/**
 * Overlays an authoritative deletion snapshot (for example the response that
 * starts an asynchronous deletion) onto listed summaries until the list
 * endpoint catches up with the same deletion attempt.
 */
export const mergeDeletionOverrides = (
  deployments: ReadonlyArray<DeploymentSummary>,
  overrides: ReadonlyMap<string, DeploymentDeletion>,
): ReadonlyArray<DeploymentSummary> => {
  if (overrides.size === 0) {
    return deployments;
  }
  return deployments.map((summary) => {
    const override = overrides.get(summary.id);
    if (
      override === undefined ||
      deletionOverrideSettled(summary.deletion, override)
    ) {
      return summary;
    }
    return withDeletion(summary, override);
  });
};

/**
 * Drops overrides once the authoritative list reflects the deletion attempt
 * or the row is gone, keeping the overlay cache bounded to in-flight starts.
 */
export const pruneDeletionOverrides = (
  deployments: ReadonlyArray<DeploymentSummary>,
  overrides: ReadonlyMap<string, DeploymentDeletion>,
): ReadonlyMap<string, DeploymentDeletion> => {
  if (overrides.size === 0) {
    return overrides;
  }
  const byId = new Map(deployments.map((summary) => [summary.id, summary]));
  const next = new Map(overrides);
  for (const [id, override] of overrides) {
    const summary = byId.get(id);
    if (
      summary === undefined ||
      deletionOverrideSettled(summary.deletion, override)
    ) {
      next.delete(id);
    }
  }
  return next.size === overrides.size ? overrides : next;
};

export const hasDeletingDeployment = (
  deployments: ReadonlyArray<DeploymentSummary>,
): boolean =>
  deployments.some((summary) => summary.deletion.state === "deleting");

export const deploymentListStateFromResult = (
  result: AsyncResult.AsyncResult<ReadonlyArray<DeploymentSummary>, unknown>,
): DeploymentListState => {
  const value = AsyncResult.value(result);
  const deployments = Option.isSome(value) ? value.value : undefined;
  const failed = AsyncResult.isFailure(result);
  return {
    deployments,
    loading: deployments === undefined && !failed,
    requestError: failed
      ? describeDeploymentError(Cause.squash(result.cause))
      : undefined,
  };
};
