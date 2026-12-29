import { CONFIG_CONTEXT_KEYS } from "./constants.ts";
import { configSchema } from "./schema.ts";
import type { ResolvedConfig } from "./types.ts";

/** Abstracts CDK context access so tests can inject a reader. */
export type ContextReader = (key: string) => unknown;

/** Environment variables parsed into the deployment target. */
export type ConfigEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * Boundary between CDK context and typed config: reads exactly
 * CONFIG_CONTEXT_KEYS, uses the injected environment (defaulting to
 * process.env for CLI callers), applies schema
 * defaults/coercion/validation/derivation, and returns resolved config. On
 * failure throws one Error listing every issue on its own line so synthesis
 * reports all context errors together.
 */
export const loadConfig = (
  read: ContextReader,
  environment: ConfigEnvironment = process.env,
): ResolvedConfig => {
  const context = Object.fromEntries(
    CONFIG_CONTEXT_KEYS.map((key) => [key, read(key)]),
  );
  const result = configSchema.safeParse({
    ...context,
    environment,
  });
  if (!result.success) {
    throw new Error(
      result.error.issues.map((issue) => issue.message).join("\n"),
    );
  }
  return result.data;
};
