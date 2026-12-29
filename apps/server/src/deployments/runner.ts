import { Cause, Effect, Exit } from "effect";
import type {
  DeploymentErrorKind,
  DeploymentEventLevel,
  DeploymentOutputs,
  DeploymentPhase,
} from "@opencode-bazook/contracts";
import { redactLogText } from "../redaction.ts";
import { CdkToolkitError, type CdkToolkitAdapter } from "./cdk-toolkit.ts";
import type { DeploymentIdentity } from "./identity.ts";
import {
  InitialRevealSlot,
  precheckReveal,
  resolveRevealAfterRead,
  type RevealPrecheck,
  type RevealResolution,
} from "./password-reveal.ts";
import {
  appendEventToRecord,
  isTerminal,
  type DeploymentRecord,
} from "./records.ts";
import type { ValidatedDeploymentInput } from "./request.ts";
import type { SecretsParameterInput, SsmSecretsAdapter } from "./ssm.ts";

export interface DeploymentFailure {
  readonly message: string;
  readonly kind?: DeploymentErrorKind;
}

export interface DeploymentRunnerDeps {
  readonly toolkit: CdkToolkitAdapter;
  readonly ssm: SsmSecretsAdapter;
  readonly now: () => string;
  readonly updateRecord: (
    id: string,
    update: (record: DeploymentRecord) => DeploymentRecord,
  ) => Effect.Effect<void>;
  readonly finishRecord: (
    id: string,
    update: (record: DeploymentRecord) => DeploymentRecord,
  ) => Effect.Effect<void>;
}

export const describeFailure = (error: unknown): DeploymentFailure => {
  if (error instanceof CdkToolkitError) {
    return { message: error.message, kind: error.kind };
  }
  if (error instanceof Error) {
    return { message: error.message };
  }
  return { message: String(error) };
};

const markRunning = (
  record: DeploymentRecord,
  now: () => string,
): DeploymentRecord => {
  if (record.status !== "queued") {
    return record;
  }
  const running: DeploymentRecord = {
    ...record,
    status: "running",
    startedAt: now(),
  };
  return appendEventToRecord(running, "info", "Deployment started", now());
};

const finishSuccess = (
  deps: DeploymentRunnerDeps,
  id: string,
  outputs: DeploymentOutputs,
  reveal: RevealResolution,
): Effect.Effect<void> =>
  deps.finishRecord(id, (record) => {
    const staged: DeploymentRecord = {
      ...record,
      status: "succeeded",
      outputs,
      finishedAt: deps.now(),
      revealSlot: reveal.slot,
    };
    const succeeded = appendEventToRecord(
      staged,
      "info",
      "Deployment succeeded",
      deps.now(),
    );
    return appendEventToRecord(
      succeeded,
      reveal.eventLevel,
      reveal.eventMessage,
      deps.now(),
    );
  });

const finishFailure = (
  deps: DeploymentRunnerDeps,
  id: string,
  failure: DeploymentFailure,
): Effect.Effect<void> => {
  const message = redactLogText(failure.message);
  return deps.finishRecord(id, (record) => {
    const failed: DeploymentRecord = {
      ...record,
      status: "failed",
      error:
        failure.kind === undefined
          ? { message }
          : { message, kind: failure.kind },
      finishedAt: deps.now(),
      revealSlot: InitialRevealSlot,
    };
    return appendEventToRecord(failed, "error", message, deps.now());
  });
};

const resolveRevealAfterSuccess = Effect.fn("DeploymentRunner.resolveReveal")(
  function* (
    ssm: SsmSecretsAdapter,
    precheck: RevealPrecheck,
    secretsInput: SecretsParameterInput,
  ) {
    if (precheck.kind === "resolved") {
      return precheck.resolution;
    }
    const result = yield* ssm.getSecretsParameter({
      ...secretsInput,
      withDecryption: true,
    });
    return resolveRevealAfterRead(result);
  },
);

export const runDeployment = Effect.fn("DeploymentRunner.run")(function* (
  deps: DeploymentRunnerDeps,
  deploymentIdentity: DeploymentIdentity,
  validated: ValidatedDeploymentInput,
) {
  const id = deploymentIdentity.id;

  yield* deps.updateRecord(id, (record) => markRunning(record, deps.now));

  const updatePhase = (phase: DeploymentPhase): Effect.Effect<void> =>
    deps.updateRecord(id, (record) => {
      if (isTerminal(record.status) || record.phase === phase) {
        return record;
      }
      return appendEventToRecord(
        { ...record, phase },
        "info",
        "Phase: " + phase,
        deps.now(),
      );
    });

  const addEvent = (
    level: DeploymentEventLevel,
    message: string,
  ): Effect.Effect<void> =>
    deps.updateRecord(id, (record) => {
      if (isTerminal(record.status)) {
        return record;
      }
      return appendEventToRecord(record, level, message, deps.now());
    });

  const secretsInput: SecretsParameterInput = {
    region: validated.region,
    profile: validated.profile,
    name: validated.config.secretsParameterName,
  };
  const precheckResult = yield* deps.ssm.getSecretsParameter({
    ...secretsInput,
    withDecryption: false,
  });
  const precheck = precheckReveal(precheckResult);

  const exit = yield* Effect.exit(
    deps.toolkit.deploy({
      identity: deploymentIdentity,
      account: validated.account,
      region: validated.region,
      profile: validated.profile,
      config: validated.config,
      context: validated.context,
      onPhase: (phase) => updatePhase(phase),
      onEvent: (level, message) => addEvent(level, message),
    }),
  );

  if (Exit.isSuccess(exit)) {
    const reveal = yield* resolveRevealAfterSuccess(
      deps.ssm,
      precheck,
      secretsInput,
    );
    yield* finishSuccess(deps, id, exit.value, reveal);
    return;
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    return;
  }
  yield* finishFailure(deps, id, describeFailure(Cause.squash(exit.cause)));
});
