import type { AwsLoginCommand } from "./auth-parsing.ts";

export const missingCliMessage =
  'AWS CLI is required for Local connector startup, but "aws" was not found. Install AWS CLI v2 and ensure "aws" is available on PATH, then retry.';

export const unsupportedLoginMessage = (command: AwsLoginCommand): string =>
  'The installed AWS CLI does not support "' +
  command +
  '". Upgrade to a recent AWS CLI v2 release and retry.';

export const profileLabel = (profile: string | undefined): string =>
  profile === undefined
    ? "the default credential chain"
    : 'profile "' + profile + '"';

export const nonInteractiveLoginMessage = (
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

export const callerIdentityCommandFailureMessage = (detail: string): string =>
  "Failed to run the AWS CLI while checking authentication: " + detail;

export const unexpectedCallerIdentityMessage =
  "AWS STS returned an unexpected caller identity response.";

export const missingProfileMessage = (profile: string): string =>
  'AWS profile "' +
  profile +
  '" was not found in the AWS config or credentials files. Configure the profile, choose another with --profile, or omit --profile to use the default credential chain.';

export const loadProfilesFailureMessage = (detail: string): string =>
  "Failed to load AWS config or credentials files: " + detail;

export const loginCommandFailureMessage = (
  command: AwsLoginCommand,
  detail: string,
): string => "Failed to run the AWS CLI during " + command + ": " + detail;

export const loginFailedMessage = (
  command: AwsLoginCommand,
  profile: string | undefined,
  exitCode: number,
): string =>
  command +
  " failed for " +
  profileLabel(profile) +
  " (exit code " +
  String(exitCode) +
  "). Resolve the AWS login error above, then retry.";

export const stillUnauthenticatedMessage = (
  command: AwsLoginCommand,
  profile: string | undefined,
): string =>
  'AWS authentication still failed after "' +
  command +
  '" for ' +
  profileLabel(profile) +
  ". Retry the login flow or check your AWS configuration.";
