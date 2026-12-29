import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type {
  DeploymentDeletion,
  DeploymentSnapshot,
} from "@opencode-bazook/contracts";
import { useCallback, useEffect, useState } from "react";
import { listDeploymentsAtom } from "#/lib/connector.ts";
import {
  DeploymentListPollIntervalMs,
  deploymentListStateFromResult,
  hasDeletingDeployment,
  mergeDeletionOverrides,
} from "../deployment-list.ts";

export type DeploymentListAtom = typeof listDeploymentsAtom;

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

  const baseState = deploymentListStateFromResult(result);
  const deployments =
    baseState.deployments === undefined
      ? undefined
      : mergeDeletionOverrides(baseState.deployments, deletionOverrides);
  const state =
    deployments === undefined ? baseState : { ...baseState, deployments };

  const applyDeletionSnapshot = useCallback((snapshot: DeploymentSnapshot) => {
    setDeletionOverrides((current) => {
      const next = new Map(current);
      next.set(snapshot.id, snapshot.deletion);
      return next;
    });
  }, []);

  const deleting =
    deployments !== undefined && hasDeletingDeployment(deployments);
  const pollIntervalMs = options.pollIntervalMs ?? DeploymentListPollIntervalMs;

  useEffect(() => {
    if (!deleting) {
      return;
    }
    const handle = setTimeout(() => {
      refresh();
    }, pollIntervalMs);
    return () => {
      clearTimeout(handle);
    };
  }, [deleting, deployments, pollIntervalMs, refresh]);

  return {
    state,
    retry: refresh,
    refresh,
    applyDeletionSnapshot,
  };
}
