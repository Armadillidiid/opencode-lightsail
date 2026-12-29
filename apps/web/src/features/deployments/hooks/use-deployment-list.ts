import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useCallback } from "react";
import { listDeploymentsAtom } from "#/lib/connector.ts";
import { deploymentListStateFromResult } from "../deployment-list.ts";

export type DeploymentListAtom = typeof listDeploymentsAtom;

export function useDeploymentList(
  atom: DeploymentListAtom = listDeploymentsAtom,
) {
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);

  const retry = useCallback(() => {
    refresh();
  }, [refresh]);

  return {
    state: deploymentListStateFromResult(result),
    retry,
  };
}
