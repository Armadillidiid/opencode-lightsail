import { Effect, Result, Schema } from "effect";
import type { Writable } from "node:stream";
import type { AwsIdentity } from "@opencode-bazook/contracts";
import type { AwsCliResult, AwsCliRunner } from "./cli.ts";
import {
  hasAwsProfile,
  isSsoProfile,
  loadAwsProfiles,
  resolveDefaultRegion,
  resolveEffectiveAwsProfile,
  type AwsProfiles,
} from "./profile.ts";

export { AwsCliError } from "./cli.ts";
export type { AwsCliResult, AwsCliRunner, AwsCliRunOptions } from "./cli.ts";

export class AwsAuthError extends Schema.TaggedError<AwsAuthError>()(
  "AwsAuthError",
  {
    message: Schema.String,
  },
) {}

export type AwsProfilesLoader = (
  env: NodeJS.ProcessEnv,
) => Effect.Effect<AwsProfiles, AwsAuthError>;

export interface ResolveAwsIdentityOptions {
  readonly profile?: string | undefined;
  readonly interactive: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly runAwsCli: AwsCliRunner;
  readonly forwardOutputTo?: Writable | undefined;
  readonly loadAwsProfiles?: AwsProfilesLoader | undefined;
}

export interface AwsCallerIdentity {
  readonly account: string;
  readonly arn: string;
}

export type AwsLoginCommand = "aws login" | "aws sso login";

export interface AwsLoginPlan {
  readonly profile: string | undefined;
  readonly effectiveProfile: string;
  readonly useSso: boolean;
  readonly command: AwsLoginCommand;
  readonly args: ReadonlyArray<string>;
}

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

const CallerIdentityResponse = Schema.Struct({
  Account: Schema.NonEmptyString,
  Arn: Schema.NonEmptyString,
});

const missingCliMessage =
  'AWS CLI is required for Local connector startup, but "aws" was not found. Install AWS CLI v2 and ensure "aws" is available on PATH, then retry.';

const unsupportedLoginMessage = (command: string): string =>
  'The installed AWS CLI does not support "' +
  command +
  '". Upgrade to a recent AWS CLI v2 release and retry.';

const authArgs = (profile: string | undefined): ReadonlyArray<string> => [
  "sts",
  "get-caller-identity",
  "--output",
  "json",
  ...(profile === undefined ? [] : ["--profile", profile]),
];

const parseCallerIdentity = (
  result: AwsCliResult,
): AwsCallerIdentity | undefined => {
  if (result.exitCode !== 0) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
  const decoded = Schema.decodeUnknownResult(CallerIdentityResponse)(parsed);
  if (Result.isFailure(decoded)) {
    return undefined;
  }
  return {
    account: decoded.success.Account,
    arn: decoded.success.Arn,
  };
};

const isUnsupportedLoginResult = (result: AwsCliResult): boolean => {
  if (result.exitCode === 0) {
    return false;
  }
  const output = (result.stdout + "\n" + result.stderr).toLowerCase();
  return /(invalid choice|unknown command|unknown operation|unrecognized|unknown option)/.test(
    output,
  );
};

const profileLabel = (profile: string | undefined): string =>
  profile === undefined
    ? "the default credential chain"
    : 'profile "' + profile + '"';

/**
 * Run the STS caller-identity check. Returns undefined when AWS rejects the
 * check (unauthenticated); malformed responses and CLI spawn failures fail.
 */
export const checkAwsCallerIdentity = (
  options: CheckAwsCallerIdentityOptions,
): Effect.Effect<AwsCallerIdentity | undefined, AwsAuthError> =>
  options.runAwsCli(authArgs(options.profile)).pipe(
    Effect.mapError((error) =>
      error.kind === "unavailable"
        ? new AwsAuthError({ message: missingCliMessage })
        : new AwsAuthError({
            message:
              "Failed to run the AWS CLI while checking authentication: " +
              error.message,
          }),
    ),
    Effect.flatMap((result) => {
      const identity = parseCallerIdentity(result);
      if (identity !== undefined) {
        return Effect.succeed(identity);
      }
      if (result.exitCode === 0) {
        return Effect.fail(
          new AwsAuthError({
            message: "AWS STS returned an unexpected caller identity response.",
          }),
        );
      }
      return Effect.succeed(undefined);
    }),
  );

const nonInteractiveMessage = (
  profile: string | undefined,
  useSso: boolean,
  effectiveProfile: string,
): string => {
  if (useSso) {
    const command = "aws sso login --profile " + effectiveProfile;
    return profile === undefined
      ? 'AWS authentication failed for the default credential chain and no interactive terminal is available to run "aws sso login". Configure AWS credentials or run "' +
          command +
          '" in an interactive terminal, then retry.'
      : 'AWS authentication failed for profile "' +
          profile +
          '" and no interactive terminal is available to run "aws sso login". Run "' +
          command +
          '" in an interactive terminal, then retry.';
  }
  return profile === undefined
    ? 'AWS authentication failed for the default credential chain and no interactive terminal is available to run "aws login". Configure AWS credentials or run "aws login" in an interactive terminal, then retry.'
    : 'AWS authentication failed for profile "' +
        profile +
        '" and no interactive terminal is available to run "aws login". Run "aws login --profile ' +
        profile +
        '" in an interactive terminal, then retry.';
};

const defaultLoadAwsProfiles: AwsProfilesLoader = (env) =>
  Effect.tryPromise({
    try: () => loadAwsProfiles(env),
    catch: (error) =>
      new AwsAuthError({
        message:
          "Failed to load AWS config or credentials files: " +
          (error instanceof Error ? error.message : String(error)),
      }),
  });

/**
 * Validate the selected AWS profile and resolve the interactive login command
 * without running it. Missing explicit profiles and non-interactive failures
 * are reported before any login UI or child process starts.
 */
export const resolveAwsLoginPlan = (
  options: ResolveAwsLoginPlanOptions,
): Effect.Effect<AwsLoginPlan, AwsAuthError> =>
  Effect.gen(function* () {
    const profile = options.profile;
    const loadProfiles = options.loadAwsProfiles ?? defaultLoadAwsProfiles;
    const profiles = yield* loadProfiles(options.env);
    if (profile !== undefined && !hasAwsProfile(profile, profiles)) {
      return yield* Effect.fail(
        new AwsAuthError({
          message:
            'AWS profile "' +
            profile +
            '" was not found in the AWS config or credentials files. Configure the profile, choose another with --profile, or omit --profile to use the default credential chain.',
        }),
      );
    }

    const effectiveProfile = resolveEffectiveAwsProfile(profile, options.env);
    const useSso = isSsoProfile(effectiveProfile, profiles);

    if (!options.interactive) {
      return yield* Effect.fail(
        new AwsAuthError({
          message: nonInteractiveMessage(profile, useSso, effectiveProfile),
        }),
      );
    }

    const args = useSso
      ? ["sso", "login", "--profile", effectiveProfile]
      : profile === undefined
        ? ["login"]
        : ["login", "--profile", profile];
    return {
      profile,
      effectiveProfile,
      useSso,
      command: useSso ? "aws sso login" : "aws login",
      args,
    };
  });

/**
 * Run an AWS login plan with inherited stdin and forwarded child output.
 */
export const runAwsLogin = (
  options: RunAwsLoginOptions,
): Effect.Effect<void, AwsAuthError> => {
  const { plan } = options;
  return options
    .runAwsCli(plan.args, {
      stdin: "inherit",
      forwardTo: options.forwardOutputTo,
    })
    .pipe(
      Effect.mapError((error) =>
        error.kind === "unavailable"
          ? new AwsAuthError({ message: missingCliMessage })
          : new AwsAuthError({
              message:
                "Failed to run the AWS CLI during " +
                plan.command +
                ": " +
                error.message,
            }),
      ),
      Effect.flatMap((result) => {
        if (result.exitCode === 0) {
          return Effect.void;
        }
        if (isUnsupportedLoginResult(result)) {
          return Effect.fail(
            new AwsAuthError({
              message: unsupportedLoginMessage(plan.command),
            }),
          );
        }
        return Effect.fail(
          new AwsAuthError({
            message:
              plan.command +
              " failed for " +
              profileLabel(plan.profile) +
              " (exit code " +
              String(result.exitCode) +
              "). Resolve the AWS login error above, then retry.",
          }),
        );
      }),
    );
};

/**
 * Re-check caller identity after login and fail actionably if it is still
 * unavailable.
 */
export const recheckAwsCallerIdentity = (
  options: RecheckAwsCallerIdentityOptions,
): Effect.Effect<AwsCallerIdentity, AwsAuthError> =>
  Effect.gen(function* () {
    const rechecked = yield* checkAwsCallerIdentity({
      profile: options.plan.profile,
      runAwsCli: options.runAwsCli,
    });
    if (rechecked === undefined) {
      return yield* Effect.fail(
        new AwsAuthError({
          message:
            'AWS authentication still failed after "' +
            options.plan.command +
            '" for ' +
            profileLabel(options.plan.profile) +
            ". Retry the login flow or check your AWS configuration.",
        }),
      );
    }
    return rechecked;
  });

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

/**
 * Resolve and verify the active AWS identity for the Local connector lifetime.
 * Runs STS caller identity, performs an interactive login with one re-check
 * when needed, and returns the cached identity payload.
 */
export const resolveAwsIdentity = Effect.fn("resolveAwsIdentity")(function* (
  options: ResolveAwsIdentityOptions,
) {
  const profile = options.profile;
  const checked = yield* checkAwsCallerIdentity({
    profile,
    runAwsCli: options.runAwsCli,
  });
  if (checked !== undefined) {
    return makeAwsIdentity(profile, checked, options.env);
  }

  const plan = yield* resolveAwsLoginPlan({
    profile,
    interactive: options.interactive,
    env: options.env,
    loadAwsProfiles: options.loadAwsProfiles,
  });
  yield* runAwsLogin({
    plan,
    runAwsCli: options.runAwsCli,
    forwardOutputTo: options.forwardOutputTo,
  });
  const rechecked = yield* recheckAwsCallerIdentity({
    plan,
    runAwsCli: options.runAwsCli,
  });
  return makeAwsIdentity(profile, rechecked, options.env);
});
