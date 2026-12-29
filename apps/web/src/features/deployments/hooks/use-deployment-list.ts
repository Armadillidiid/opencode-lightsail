import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type {
  DeploymentDeletion,
  DeploymentSnapshot,
} from "@opencode-bazook/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { listDeploymentsAtom } from "#/lib/connector.ts";
import {
  DeploymentListPollIntervalMs,
  deploymentListStateFromResult,
  hasDeletingDeployment,
  mergeDeletionOverrides,
  pruneDeletionOverrides,
} from "../deployment-list.ts";

export type DeploymentListAtom = typeof listDeploymentsAtom;

export type DeletionSnapshotInput = Pick<DeploymentSnapshot, "id" | "deletion">;

export interface UseDeploymentListOptions {
  readonly pollIntervalMs?: number;
}

export function useDeploymentList(
  atom: DeploymentListAtom = listDeploymentsAtom,
  options: UseDeploymentListOptions = {},
) {
  const result = useAtomValue(atom);
  const refreshAtom = useAtomRefresh(atom);
  const [deletionOverrides, setDeletionOverrides] = useState<
    ReadonlyMap<string, DeploymentDeletion>
  >(() => new Map());

  const refresh = useCallback(() => {
    refreshAtom();
  }, [refreshAtom]);

  const baseState = useMemo(
    () => deploymentListStateFromResult(result),
    [result],
  );
  const deployments = useMemo(
    () =>
      baseState.deployments === undefined
        ? undefined
        : mergeDeletionOverrides(baseState.deployments, deletionOverrides),
    [baseState.deployments, deletionOverrides],
  );
  const state = useMemo(
    () =>
      deployments === undefined ? baseState : { ...baseState, deployments },
    [baseState, deployments],
  );

  const applyDeletionSnapshot = useCallback(
    (snapshot: DeletionSnapshotInput) => {
      setDeletionOverrides((current) => {
        const pruned =
          baseState.deployments === undefined
            ? current
            : pruneDeletionOverrides(baseState.deployments, current);
        const next = new Map(pruned);
        next.set(snapshot.id, snapshot.deletion);
        return next;
      });
    },
    [baseState.deployments],
  );

  const deleting =
    deployments !== undefined && hasDeletingDeployment(deployments);
  const pollIntervalMs = options.pollIntervalMs ?? DeploymentListPollIntervalMs;

  useEffect(() => {
    if (!deleting) {
      return;
    }
    const handle = setInterval(() => {
      refresh();
    }, pollIntervalMs);
    return () => {
      clearInterval(handle);
    };
  }, [deleting, pollIntervalMs, refresh]);

  return {
    state,
    retry: refresh,
    refresh,
    applyDeletionSnapshot,
  };
}
