import { Cause, Effect, Exit } from "effect";
import type { DeploymentError as DeploymentErrorPayload } from "@opencode-bazook/contracts";
import type { CdkToolkitAdapter } from "./cdk-toolkit.ts";
import { sanitizeDeploymentEventMessage } from "./events.ts";
import type { DeploymentIdentity } from "./identity.ts";
import {
  deleteDeployment,
  finishDeploymentDeletion,
  type DeleteDeploymentTiming,
  type DeleteTransition,
  type DeploymentTarget,
  type RegistryState,
} from "./registry.ts";
import { describeFailure } from "./runner.ts";

export interface DeletionRunnerDeps {
  readonly toolkit: CdkToolkitAdapter;
  readonly now: () => string;
  readonly updateState: (
    update: (state: RegistryState) => RegistryState,
  ) => Effect.Effect<void>;
}

/**
 * Decide whether a Deployment can start deletion and atomically claim the
 * single-flight deletion operation when accepted.
 */
export const planDeletion = (
  state: RegistryState,
  id: string,
  timing: DeleteDeploymentTiming,
): readonly [DeleteTransition, RegistryState] => {
  const transition = deleteDeployment(state, id, timing);
  return [transition, transition.state];
};

const describeDeletionFailure = (error: unknown): DeploymentErrorPayload => {
  const failure = describeFailure(error);
  const message = sanitizeDeploymentEventMessage(failure.message);
  return failure.kind === undefined
    ? { message }
    : { message, kind: failure.kind };
};

export const runDeletion = Effect.fn("DeploymentDeletion.run")(function* (
  deps: DeletionRunnerDeps,
  id: string,
  identity: DeploymentIdentity,
  target: DeploymentTarget,
) {
  const result = yield* Effect.exit(
    deps.toolkit.delete({
      identity,
      region: target.region,
      profile: target.profile,
    }),
  );
  if (Exit.isSuccess(result)) {
    yield* deps.updateState((state) =>
      finishDeploymentDeletion(state, id, {
        outcome: { ok: true },
        finishedAt: deps.now(),
        timestamp: deps.now(),
      }),
    );
    return;
  }
  if (Cause.hasInterruptsOnly(result.cause)) {
    return;
  }
  yield* deps.updateState((state) =>
    finishDeploymentDeletion(state, id, {
      outcome: {
        ok: false,
        error: describeDeletionFailure(Cause.squash(result.cause)),
      },
      finishedAt: deps.now(),
      timestamp: deps.now(),
    }),
  );
});
