import { useAtomSet } from "@effect/atom-react";
import type { DeploymentPasswordRevealResponse } from "@opencode-bazook/contracts";
import { Cause, Exit } from "effect";
import { Atom } from "effect/reactivity";
import { useCallback } from "react";
import {
  revealDeploymentPasswordAtom,
  type GetDeploymentArg,
} from "#/lib/connector.ts";

export type RevealDeploymentPasswordAtom = typeof revealDeploymentPasswordAtom;

/**
 * Calls the reveal atom and immediately resets it after the request settles so
 * the shared runtime never retains a revealed password in its AsyncResult.
 * A late settlement after unmount still runs the reset in `finally`.
 */
export function useRevealDeploymentPassword(
  atom: RevealDeploymentPasswordAtom = revealDeploymentPasswordAtom,
): (id: string) => Promise<DeploymentPasswordRevealResponse> {
  const reveal = useAtomSet(atom, { mode: "promiseExit" });
  const reset = useAtomSet(atom);
  return useCallback(
    async (id: string) => {
      try {
        const exit = await reveal({ id } satisfies GetDeploymentArg);
        if (Exit.isFailure(exit)) {
          throw Cause.squash(exit.cause);
        }
        return exit.value;
      } finally {
        reset(Atom.Reset);
      }
    },
    [reveal, reset],
  );
}
