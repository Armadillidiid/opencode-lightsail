import { Result, type Effect } from "effect";
import {
  AwsAuthError,
  type AwsLoginCommand,
  type AwsLoginPlan,
} from "./auth-parsing.ts";
import {
  missingProfileMessage,
  nonInteractiveLoginMessage,
} from "./auth-messages.ts";
import {
  hasAwsProfile,
  isSsoProfile,
  resolveEffectiveAwsProfile,
  type AwsProfiles,
} from "./profile.ts";

export type AwsProfilesLoader = (
  env: NodeJS.ProcessEnv,
) => Effect.Effect<AwsProfiles, AwsAuthError>;

export interface DecideAwsLoginPlanOptions {
  readonly profile?: string | undefined;
  readonly interactive: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly profiles: AwsProfiles;
}

/** Build AWS CLI login arguments for the selected profile and login mode. */
export const loginArgs = (
  profile: string | undefined,
  effectiveProfile: string,
  useSso: boolean,
): ReadonlyArray<string> =>
  useSso
    ? ["sso", "login", "--profile", effectiveProfile]
    : profile === undefined
      ? ["login"]
      : ["login", "--profile", profile];

/**
 * Decide the interactive AWS login plan from loaded profiles. Missing explicit
 * profiles and non-interactive runs fail before any login UI or child process
 * starts.
 */
export const decideAwsLoginPlan = (
  options: DecideAwsLoginPlanOptions,
): Result.Result<AwsLoginPlan, AwsAuthError> => {
  const profile = options.profile;
  if (profile !== undefined && !hasAwsProfile(profile, options.profiles)) {
    return Result.fail(
      new AwsAuthError({ message: missingProfileMessage(profile) }),
    );
  }

  const effectiveProfile = resolveEffectiveAwsProfile(profile, options.env);
  const useSso = isSsoProfile(effectiveProfile, options.profiles);

  if (!options.interactive) {
    return Result.fail(
      new AwsAuthError({
        message: nonInteractiveLoginMessage(profile, useSso, effectiveProfile),
      }),
    );
  }

  const command: AwsLoginCommand = useSso ? "aws sso login" : "aws login";
  return Result.succeed({
    profile,
    effectiveProfile,
    useSso,
    command,
    args: loginArgs(profile, effectiveProfile, useSso),
  });
};
