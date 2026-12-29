import { Effect, Result } from "effect";
import type { Writable } from "node:stream";
import type { AwsIdentity } from "@opencode-bazook/contracts";
import {
  callerIdentityCommandFailureMessage,
  loadProfilesFailureMessage,
  loginCommandFailureMessage,
  loginFailedMessage,
  missingCliMessage,
  stillUnauthenticatedMessage,
  unexpectedCallerIdentityMessage,
  unsupportedLoginMessage,
} from "./auth-messages.ts";
import { decideAwsLoginPlan, type AwsProfilesLoader } from "./auth-plan.ts";
import {
  AwsAuthError,
  isUnsupportedLoginResult,
  parseCallerIdentity,
  type AwsCallerIdentity,
  type AwsLoginPlan,
} from "./auth-parsing.ts";
import type { AwsCliRunner } from "./cli.ts";
import { loadAwsProfiles, resolveDefaultRegion } from "./profile.ts";

export interface CheckAwsCallerIdentityOptions {
  readonly profile?: string | undefined;
  readonly runAwsCli: AwsCliRunner;
}

export interface ResolveAwsLoginPlanOptions {
  readonly profile?: string | undefined;
  readonly interactive: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly loadAwsProfiles?: AwsProfilesLoader | undefined;
}

export interface RunAwsLoginOptions {
  readonly plan: AwsLoginPlan;
  readonly runAwsCli: AwsCliRunner;
  readonly forwardOutputTo?: Writable | undefined;
}

export interface RecheckAwsCallerIdentityOptions {
  readonly plan: AwsLoginPlan;
  readonly runAwsCli: AwsCliRunner;
}

const callerIdentityArgs = (
  profile: string | undefined,
): ReadonlyArray<string> => [
  "sts",
  "get-caller-identity",
  "--output",
  "json",
  ...(profile === undefined ? [] : ["--profile", profile]),
];

const defaultLoadAwsProfiles: AwsProfilesLoader = (env) =>
  Effect.tryPromise({
    try: () => loadAwsProfiles(env),
    catch: (error) =>
      new AwsAuthError({
        message: loadProfilesFailureMessage(
          error instanceof Error ? error.message : String(error),
        ),
      }),
  });

/**
 * Run the STS caller-identity check. Returns undefined when AWS rejects the
 * check (unauthenticated); malformed responses and CLI spawn failures fail.
 */
export const checkAwsCallerIdentity = Effect.fn("checkAwsCallerIdentity")(
  function* (
    options: CheckAwsCallerIdentityOptions,
  ): Effect.fn.Return<AwsCallerIdentity | undefined, AwsAuthError> {
    const result = yield* options
      .runAwsCli(callerIdentityArgs(options.profile))
      .pipe(
        Effect.mapError((error) =>
          error.kind === "unavailable"
            ? new AwsAuthError({ message: missingCliMessage })
            : new AwsAuthError({
                message: callerIdentityCommandFailureMessage(error.message),
              }),
        ),
      );
    const identity = parseCallerIdentity(result);
    if (identity !== undefined) {
      return identity;
    }
    if (result.exitCode === 0) {
      return yield* Effect.fail(
        new AwsAuthError({ message: unexpectedCallerIdentityMessage }),
      );
    }
    return undefined;
  },
);

/**
 * Validate the selected AWS profile and resolve the interactive login command
 * without running it.
 */
export const resolveAwsLoginPlan = Effect.fn("resolveAwsLoginPlan")(function* (
  options: ResolveAwsLoginPlanOptions,
): Effect.fn.Return<AwsLoginPlan, AwsAuthError> {
  const loadProfiles = options.loadAwsProfiles ?? defaultLoadAwsProfiles;
  const profiles = yield* loadProfiles(options.env);
  const decision = decideAwsLoginPlan({
    profile: options.profile,
    interactive: options.interactive,
    env: options.env,
    profiles,
  });
  if (Result.isFailure(decision)) {
    return yield* Effect.fail(decision.failure);
  }
  return decision.success;
});

/** Run an AWS login plan with inherited stdin and forwarded child output. */
export const runAwsLogin = Effect.fn("runAwsLogin")(function* (
  options: RunAwsLoginOptions,
): Effect.fn.Return<void, AwsAuthError> {
  const { plan } = options;
  const result = yield* options
    .runAwsCli(plan.args, {
      stdin: "inherit",
      forwardTo: options.forwardOutputTo,
    })
    .pipe(
      Effect.mapError((error) =>
        error.kind === "unavailable"
          ? new AwsAuthError({ message: missingCliMessage })
          : new AwsAuthError({
              message: loginCommandFailureMessage(plan.command, error.message),
            }),
      ),
    );
  if (result.exitCode === 0) {
    return;
  }
  if (isUnsupportedLoginResult(result)) {
    return yield* Effect.fail(
      new AwsAuthError({ message: unsupportedLoginMessage(plan.command) }),
    );
  }
  return yield* Effect.fail(
    new AwsAuthError({
      message: loginFailedMessage(plan.command, plan.profile, result.exitCode),
    }),
  );
});

/**
 * Re-check caller identity after login and fail actionably if it is still
 * unavailable.
 */
export const recheckAwsCallerIdentity = Effect.fn("recheckAwsCallerIdentity")(
  function* (
    options: RecheckAwsCallerIdentityOptions,
  ): Effect.fn.Return<AwsCallerIdentity, AwsAuthError> {
    const rechecked = yield* checkAwsCallerIdentity({
      profile: options.plan.profile,
      runAwsCli: options.runAwsCli,
    });
    if (rechecked === undefined) {
      return yield* Effect.fail(
        new AwsAuthError({
          message: stillUnauthenticatedMessage(
            options.plan.command,
            options.plan.profile,
          ),
        }),
      );
    }
    return rechecked;
  },
);

/** Build the connector-facing identity payload from a caller identity. */
export const makeAwsIdentity = (
  profile: string | undefined,
  identity: AwsCallerIdentity,
  env: NodeJS.ProcessEnv,
): AwsIdentity => ({
  profile: profile ?? null,
  account: identity.account,
  arn: identity.arn,
  defaultRegion: resolveDefaultRegion(env),
});
