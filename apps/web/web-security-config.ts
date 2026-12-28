import { Result } from "effect";
import { loadEnv } from "vite";
import {
  ConnectorDevOriginsEnvName,
  parseOriginList,
} from "@opencode-bazook/contracts";
import type { WebSecurityOptions } from "./src/lib/security-headers.ts";

export const readWebSecurityOptions = (
  mode: string,
  webRoot: string,
): WebSecurityOptions => {
  const env: Readonly<Record<string, string | undefined>> = loadEnv(
    mode,
    webRoot,
    "",
  );
  const raw = env[ConnectorDevOriginsEnvName];
  if (raw === undefined) {
    return {};
  }
  const parsed = parseOriginList(raw);
  if (Result.isFailure(parsed)) {
    throw new Error(
      ConnectorDevOriginsEnvName +
        " must be a comma-separated list of exact absolute http(s) origins without path, query, fragment, credentials, or wildcard",
    );
  }
  return { devOrigins: parsed.success };
};
