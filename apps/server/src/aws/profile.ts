import { parseKnownFiles } from "@smithy/core/config";
import { homedir } from "node:os";
import { join } from "node:path";

export const DefaultAwsRegion = "eu-west-2";

export interface AwsConfigPaths {
  readonly config: string;
  readonly credentials: string;
}

export type AwsProfile = Readonly<Record<string, string | undefined>>;

export type AwsProfiles = Readonly<Record<string, AwsProfile | undefined>>;

const nonEmpty = (value: string | undefined): string | undefined =>
  value !== undefined && value.length > 0 ? value : undefined;

export const normalizeAwsProfile = (
  value: string | undefined,
): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return trimmed;
};

/** Effective profile used to interpret AWS config and SSO settings. */
export const resolveEffectiveAwsProfile = (
  profile: string | undefined,
  env: NodeJS.ProcessEnv,
): string =>
  profile ??
  nonEmpty(env.AWS_PROFILE) ??
  nonEmpty(env.AWS_DEFAULT_PROFILE) ??
  "default";

export const resolveAwsConfigPaths = (
  env: NodeJS.ProcessEnv,
): AwsConfigPaths => {
  const home = nonEmpty(env.HOME) ?? homedir();
  return {
    config: nonEmpty(env.AWS_CONFIG_FILE) ?? join(home, ".aws", "config"),
    credentials:
      nonEmpty(env.AWS_SHARED_CREDENTIALS_FILE) ??
      join(home, ".aws", "credentials"),
  };
};

/**
 * Load merged AWS config and credentials profiles through the AWS SDK shared
 * INI loader, honoring the injected environment's file path overrides.
 */
export const loadAwsProfiles = async (
  env: NodeJS.ProcessEnv,
): Promise<AwsProfiles> => {
  const paths = resolveAwsConfigPaths(env);
  return parseKnownFiles({
    filepath: paths.credentials,
    configFilepath: paths.config,
    ignoreCache: true,
  });
};

const profileSection = (
  profiles: AwsProfiles,
  profile: string,
): AwsProfile | undefined =>
  Object.hasOwn(profiles, profile) ? profiles[profile] : undefined;

/** Whether a profile is defined in the AWS config or shared credentials files. */
export const hasAwsProfile = (
  profile: string,
  profiles: AwsProfiles,
): boolean => Object.hasOwn(profiles, profile);

const ssoKeys = [
  "sso_start_url",
  "sso_session",
  "sso_account_id",
  "sso_region",
  "sso_role_name",
] as const;

/** Detect IAM Identity Center profiles using the AWS SDK's SSO key set. */
export const isSsoProfile = (
  profile: string | undefined,
  profiles: AwsProfiles,
): boolean => {
  const section = profileSection(profiles, profile ?? "default");
  return (
    section !== undefined &&
    ssoKeys.some(
      (key) => Object.hasOwn(section, key) && typeof section[key] === "string",
    )
  );
};

export const resolveDefaultRegion = (env: NodeJS.ProcessEnv): string =>
  nonEmpty(env.CDK_DEFAULT_REGION) ??
  nonEmpty(env.AWS_REGION) ??
  DefaultAwsRegion;
