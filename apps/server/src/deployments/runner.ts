import { Cause, Effect, Exit } from "effect";
import type {
  DeploymentError as DeploymentErrorPayload,
  DeploymentErrorKind,
} from "@opencode-bazook/contracts";
import { redactLogText } from "../redaction.ts";
import { CdkToolkitError, type CdkToolkitAdapter } from "./cdk-toolkit.ts";
import type { DeploymentIdentity } from "./identity.ts";
import {
  precheckReveal,
  resolveRevealAfterRead,
  type RevealPrecheck,
} from "./password-reveal.ts";
import {
  appendDeploymentEvent,
  finishDeploymentFailure,
  finishDeploymentSuccess,
  startDeployment,
  updateDeploymentPhase,
  type RegistryState,
} from "./registry.ts";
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
  readonly updateState: (
    update: (state: RegistryState) => RegistryState,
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

  yield* deps.updateState((state) =>
    startDeployment(state, id, deps.now(), deps.now()),
  );

  const updatePhase = (phase: Parameters<typeof updateDeploymentPhase>[2]) =>
    deps.updateState((state) =>
      updateDeploymentPhase(state, id, phase, deps.now()),
    );

  const addEvent = (
    level: Parameters<typeof appendDeploymentEvent>[2],
    message: string,
  ) =>
    deps.updateState((state) =>
      appendDeploymentEvent(state, id, level, message, deps.now()),
    );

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
    yield* deps.updateState((state) =>
      finishDeploymentSuccess(state, id, {
        outputs: exit.value,
        reveal,
        finishedAt: deps.now(),
        succeededTimestamp: deps.now(),
        revealTimestamp: deps.now(),
      }),
    );
    return;
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    return;
  }
  const failure = describeFailure(Cause.squash(exit.cause));
  const message = redactLogText(failure.message);
  const error: DeploymentErrorPayload =
    failure.kind === undefined
      ? { message }
      : { message, kind: failure.kind };
  yield* deps.updateState((state) =>
    finishDeploymentFailure(state, id, {
      error,
      finishedAt: deps.now(),
      timestamp: deps.now(),
    }),
  );
});
