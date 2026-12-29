import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DefaultAwsRegion = "eu-west-2";

export interface AwsConfigFiles {
  readonly config: string;
  readonly credentials: string;
}

export interface AwsConfigPaths {
  readonly config: string;
  readonly credentials: string;
}

export type AwsIniSections = Readonly<
  Record<string, Readonly<Record<string, string>> | undefined>
>;

/** Parse the INI syntax used by AWS config and credentials files. */
export const parseAwsIni = (text: string): AwsIniSections => {
  const sections: Record<string, Record<string, string> | undefined> = {};
  let current: Record<string, string> | undefined;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith(";")) {
      continue;
    }
    if (line.startsWith("[") && line.endsWith("]")) {
      const name = line.slice(1, -1).trim();
      if (name.length === 0) {
        current = undefined;
        continue;
      }
      const existing = sections[name];
      if (existing === undefined) {
        const created: Record<string, string> = {};
        sections[name] = created;
        current = created;
      } else {
        current = existing;
      }
      continue;
    }
    if (current === undefined) {
      continue;
    }
    const equals = line.indexOf("=");
    if (equals <= 0) {
      continue;
    }
    const key = line.slice(0, equals).trim().toLowerCase();
    const value = line.slice(equals + 1).trim();
    if (key.length > 0) {
      current[key] = value;
    }
  }
  return sections;
};

const nonEmpty = (value: string | undefined): string | undefined =>
  value !== undefined && value.length > 0 ? value : undefined;

/** Effective profile used to interpret AWS config and SSO settings. */
export const resolveEffectiveAwsProfile = (
  profile: string | undefined,
  env: NodeJS.ProcessEnv,
): string =>
  profile ??
  nonEmpty(env.AWS_PROFILE) ??
  nonEmpty(env.AWS_DEFAULT_PROFILE) ??
  "default";

const profileConfigSection = (profile: string): string =>
  profile === "default" ? "default" : `profile ${profile}`;

/** Whether a profile is defined in the AWS config or shared credentials files. */
export const hasAwsProfile = (
  profile: string,
  files: AwsConfigFiles,
): boolean => {
  const config = parseAwsIni(files.config);
  const credentials = parseAwsIni(files.credentials);
  if (profile === "default") {
    return config.default !== undefined || credentials.default !== undefined;
  }
  return (
    config[profileConfigSection(profile)] !== undefined ||
    credentials[profile] !== undefined
  );
};

const ssoKeys = [
  "sso_start_url",
  "sso_session",
  "sso_account_id",
  "sso_role_name",
] as const;

/** Detect IAM Identity Center profiles from profile or sso-session config. */
export const isSsoProfile = (
  profile: string | undefined,
  files: AwsConfigFiles,
): boolean => {
  const config = parseAwsIni(files.config);
  const credentials = parseAwsIni(files.credentials);
  const profileSection =
    profile === undefined
      ? config.default
      : (config[profileConfigSection(profile)] ?? credentials[profile]);
  const credentialsSection =
    profile === undefined ? credentials.default : credentials[profile];
  const sessionName = profileSection?.["sso_session"];
  const sections = [
    profileSection,
    credentialsSection,
    ...(sessionName === undefined
      ? []
      : [config[`sso-session ${sessionName}`]]),
  ];
  return sections.some(
    (section) =>
      section !== undefined &&
      ssoKeys.some((key) => Object.hasOwn(section, key)),
  );
};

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

const readTextFile = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

export const loadAwsConfigFiles = (
  env: NodeJS.ProcessEnv,
  readFile: (path: string) => string = readTextFile,
): AwsConfigFiles => {
  const paths = resolveAwsConfigPaths(env);
  return {
    config: readFile(paths.config),
    credentials: readFile(paths.credentials),
  };
};

export const resolveDefaultRegion = (env: NodeJS.ProcessEnv): string =>
  nonEmpty(env.CDK_DEFAULT_REGION) ??
  nonEmpty(env.AWS_REGION) ??
  DefaultAwsRegion;
