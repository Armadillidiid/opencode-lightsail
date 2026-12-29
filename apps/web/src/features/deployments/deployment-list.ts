import type { DeploymentSummary } from "@opencode-bazook/contracts";
import { Cause, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { describeDeploymentError } from "./deployment-submit.ts";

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

export const deploymentListStateFromResult = (
  result: AsyncResult.AsyncResult<ReadonlyArray<DeploymentSummary>, unknown>,
): DeploymentListState => {
  const value = AsyncResult.value(result);
  const deployments = Option.isSome(value)
    ? sortDeploymentSummaries(value.value)
    : undefined;
  const failed = AsyncResult.isFailure(result);
  return {
    deployments,
    loading: deployments === undefined && !failed,
    requestError: failed
      ? describeDeploymentError(Cause.squash(result.cause))
      : undefined,
  };
};
