import { Cause, Effect, Exit } from "effect";
import type { DeploymentError as DeploymentErrorPayload } from "@opencode-bazook/contracts";
import { sanitizeDeploymentEventMessage } from "./events.ts";
import type { CdkToolkitAdapter } from "./cdk-toolkit.ts";
import type { DeploymentConflictKind } from "./errors.ts";
import type { DeploymentIdentity } from "./identity.ts";
import { describeFailure } from "./runner.ts";
import {
  appendEventToRecord,
  isTerminal,
  pruneState,
  releaseActive,
  replaceRecord,
  type DeploymentTarget,
  type RegistryState,
} from "./records.ts";

export type DeletionDecision =
  | { readonly outcome: "missing" }
  | {
      readonly outcome: "conflict";
      readonly message: string;
      readonly conflictKind: DeploymentConflictKind;
    }
  | {
      readonly outcome: "started";
      readonly identity: DeploymentIdentity;
      readonly target: DeploymentTarget;
    };

type FinishOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: DeploymentErrorPayload };

export interface DeletionRunnerDeps {
  readonly toolkit: CdkToolkitAdapter;
  readonly now: () => string;
  readonly updateState: (
    update: (state: RegistryState) => RegistryState,
  ) => Effect.Effect<void>;
}

const conflict = (
  message: string,
  conflictKind: DeploymentConflictKind,
): DeletionDecision => ({
  outcome: "conflict",
  message,
  conflictKind,
});

/**
 * Decide whether a Deployment can start deletion and atomically claim the
 * single-flight deletion operation when accepted.
 */
export const planDeletion = (
  state: RegistryState,
  id: string,
  now: () => string,
): readonly [DeletionDecision, RegistryState] => {
  const record = state.records.get(id);
  if (record === undefined) {
    return [{ outcome: "missing" }, state];
  }
  if (!isTerminal(record.status)) {
    return [
      conflict(
        "Only succeeded or failed deployments can be deleted.",
        "deployment_not_deletable",
      ),
      state,
    ];
  }
  if (record.deletion.state === "deleting") {
    return [
      conflict("Deletion is already in progress.", "deletion_in_progress"),
      state,
    ];
  }
  if (record.deletion.state === "deleted") {
    return [
      conflict("Deployment was already deleted.", "already_deleted"),
      state,
    ];
  }
  if (state.active !== null) {
    return [
      conflict(
        "Another deployment or deletion is active. Wait for it to finish, then retry deletion.",
        "active_operation",
      ),
      state,
    ];
  }
  const startedAt = now();
  const nextRecord = appendEventToRecord(
    {
      ...record,
      deletion: {
        state: "deleting",
        startedAt,
        finishedAt: null,
      },
    },
    "info",
    "Deletion started",
    now(),
  );
  return [
    {
      outcome: "started",
      identity: record.identity,
      target: record.target,
    },
    {
      ...replaceRecord(state, nextRecord),
      active: { kind: "deletion", id },
    },
  ];
};

const describeDeletionFailure = (error: unknown): DeploymentErrorPayload => {
  const failure = describeFailure(error);
  const message = sanitizeDeploymentEventMessage(failure.message);
  return failure.kind === undefined
    ? { message }
    : { message, kind: failure.kind };
};

const finishDeletion = (
  deps: DeletionRunnerDeps,
  id: string,
  outcome: FinishOutcome,
): Effect.Effect<void> =>
  deps.updateState((state) => {
    const record = state.records.get(id);
    if (record === undefined || record.deletion.state !== "deleting") {
      return state;
    }
    const finishedAt = deps.now();
    if (outcome.ok) {
      const nextRecord = appendEventToRecord(
        {
          ...record,
          deletion: {
            state: "deleted",
            startedAt: record.deletion.startedAt,
            finishedAt,
          },
        },
        "info",
        "Deletion completed",
        deps.now(),
      );
      return pruneState(
        releaseActive(replaceRecord(state, nextRecord), {
          kind: "deletion",
          id,
        }),
      );
    }
    const nextRecord = appendEventToRecord(
      {
        ...record,
        deletion: {
          state: "failed",
          startedAt: record.deletion.startedAt,
          finishedAt,
          error: outcome.error,
        },
      },
      "error",
      "Deletion failed: " + outcome.error.message,
      deps.now(),
    );
    return pruneState(
      releaseActive(replaceRecord(state, nextRecord), {
        kind: "deletion",
        id,
      }),
    );
  });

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
    yield* finishDeletion(deps, id, { ok: true });
    return;
  }
  if (Cause.hasInterruptsOnly(result.cause)) {
    return;
  }
  yield* finishDeletion(deps, id, {
    ok: false,
    error: describeDeletionFailure(Cause.squash(result.cause)),
  });
});
