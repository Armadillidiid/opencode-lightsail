import {
  createCredentialChain,
  fromEnv,
  fromIni,
  fromNodeProviderChain,
} from "@aws-sdk/credential-providers";

/** Shared AWS client configuration and SDK error helpers. */
export interface AwsClientConfig {
  readonly region: string;
  readonly profile: string | null;
}

export const createCredentialsProvider = (profile: string | null) => {
  if (profile !== null) {
    return fromIni({ profile, ignoreCache: true });
  }
  const envProfile = process.env.AWS_PROFILE || process.env.AWS_DEFAULT_PROFILE;
  if (envProfile === undefined || envProfile.length === 0) {
    return fromNodeProviderChain();
  }
  return createCredentialChain(
    fromEnv(),
    fromNodeProviderChain({ profile: envProfile }),
  );
};

export const errorName = (error: unknown): string => {
  if (typeof error !== "object" || error === null || !("name" in error)) {
    return "";
  }
  return typeof error.name === "string" ? error.name : "";
};

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const errorHttpStatus = (error: unknown): number | undefined => {
  if (typeof error !== "object" || error === null || !("$metadata" in error)) {
    return undefined;
  }
  const metadata = error.$metadata;
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    !("httpStatusCode" in metadata)
  ) {
    return undefined;
  }
  return typeof metadata.httpStatusCode === "number"
    ? metadata.httpStatusCode
    : undefined;
};
