import { Effect, Result, Schema } from "effect";
import type { Writable } from "node:stream";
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

interface CallerIdentity {
  readonly account: string;
  readonly arn: string;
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
): CallerIdentity | undefined => {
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

const checkCallerIdentity = (options: {
  readonly profile: string | undefined;
  readonly runAwsCli: AwsCliRunner;
}): Effect.Effect<CallerIdentity | undefined, AwsAuthError> =>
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

const runLogin = (options: {
  readonly profile: string | undefined;
  readonly command: "aws login" | "aws sso login";
  readonly args: ReadonlyArray<string>;
  readonly runAwsCli: AwsCliRunner;
  readonly forwardOutputTo: Writable | undefined;
}): Effect.Effect<void, AwsAuthError> =>
  options
    .runAwsCli(options.args, {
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
                options.command +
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
              message: unsupportedLoginMessage(options.command),
            }),
          );
        }
        return Effect.fail(
          new AwsAuthError({
            message:
              options.command +
              " failed for " +
              profileLabel(options.profile) +
              " (exit code " +
              String(result.exitCode) +
              "). Resolve the AWS login error above, then retry.",
          }),
        );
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
 * Resolve and verify the active AWS identity for the Local connector lifetime.
 * Runs STS caller identity, performs an interactive login with one re-check
 * when needed, and returns the cached identity payload.
 */
export const resolveAwsIdentity = Effect.fn("resolveAwsIdentity")(function* (
  options: ResolveAwsIdentityOptions,
) {
  const profile = options.profile;
  const checked = yield* checkCallerIdentity({
    profile,
    runAwsCli: options.runAwsCli,
  });
  if (checked !== undefined) {
    return {
      profile: profile ?? null,
      account: checked.account,
      arn: checked.arn,
      defaultRegion: resolveDefaultRegion(options.env),
    };
  }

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

  const loginArgs = useSso
    ? ["sso", "login", "--profile", effectiveProfile]
    : profile === undefined
      ? ["login"]
      : ["login", "--profile", profile];
  yield* runLogin({
    profile,
    command: useSso ? "aws sso login" : "aws login",
    args: loginArgs,
    runAwsCli: options.runAwsCli,
    forwardOutputTo: options.forwardOutputTo,
  });

  const rechecked = yield* checkCallerIdentity({
    profile,
    runAwsCli: options.runAwsCli,
  });
  if (rechecked === undefined) {
    return yield* Effect.fail(
      new AwsAuthError({
        message:
          'AWS authentication still failed after "' +
          (useSso ? "aws sso login" : "aws login") +
          '" for ' +
          profileLabel(profile) +
          ". Retry the login flow or check your AWS configuration.",
      }),
    );
  }
  return {
    profile: profile ?? null,
    account: rechecked.account,
    arn: rechecked.arn,
    defaultRegion: resolveDefaultRegion(options.env),
  };
});
