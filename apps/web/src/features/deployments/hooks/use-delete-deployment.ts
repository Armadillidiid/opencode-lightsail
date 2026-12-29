import { useAtomSet } from "@effect/atom-react";
import type { DeploymentSnapshot } from "@opencode-bazook/contracts";
import { Cause, Exit } from "effect";
import { useCallback } from "react";
import { deleteDeploymentAtom } from "#/lib/connector.ts";

export type DeleteDeploymentAtom = typeof deleteDeploymentAtom;

export function useDeleteDeployment(
  atom: DeleteDeploymentAtom = deleteDeploymentAtom,
): (id: string) => Promise<DeploymentSnapshot> {
  const remove = useAtomSet(atom, { mode: "promiseExit" });
  return useCallback(
    async (id: string) => {
      const exit = await remove({ id });
      if (Exit.isFailure(exit)) {
        throw Cause.squash(exit.cause);
      }
      return exit.value;
    },
    [remove],
  );
}
