import { parseArgs } from "node:util";
import { parseConnectorPortInput } from "@opencode-bazook/contracts";
import { Result } from "effect";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export interface CliOptions {
  readonly yes: boolean;
  readonly open: boolean;
  readonly help: boolean;
  readonly version: boolean;
  readonly port: number | undefined;
  readonly profile: string | undefined;
}

export type ParsedCliArgs =
  | { readonly ok: true; readonly options: CliOptions }
  | { readonly ok: false; readonly error: string };

export const cliUsage =
  "Usage: opencode-bazook-connector [--port <n>] [--profile <name>] [--yes] [--open] [--help] [--version]\n" +
  "  --port <n>       Loopback connector port from 1 to 65535 (overrides PORT; default: 48456)\n" +
  "  --profile <name> AWS profile for the startup auth check and connector AWS access\n" +
  "                   (accepts --profile <name> or --profile=<name>; prompts on an interactive TTY when omitted;\n" +
  "                   blank uses AWS_PROFILE/AWS_DEFAULT_PROFILE or the default credential chain;\n" +
  "                   an explicit name such as default selects that profile)\n" +
  "  --yes            Skip the interactive consent confirmation (explicit bypass only; still prompts for a profile on a TTY unless --profile is given)\n" +
  "  --open           Open the bare hosted frontend origin in the default browser (never includes the token)\n" +
  "  --help           Print this usage information and exit\n" +
  "  --version        Print the connector version and exit\n" +
  "Startup runs aws sts get-caller-identity after consent and profile selection. Interactive terminals may run\n" +
  "aws login (or aws sso login for IAM Identity Center profiles) with one re-check; non-interactive terminals fail\n" +
  "with guidance instead of logging in. Login output and prompts go to stderr.\n" +
  "Environment:\n" +
  "  CONNECTOR_WEB_ORIGIN  Exact hosted frontend origin for the Origin allowlist and handoff URL\n" +
  "                        (default: http://localhost:3000; no path, query, fragment, credentials, or wildcard)\n" +
  "  CONNECTOR_DEV_ORIGINS Comma-separated exact dev origins allowed in addition to the hosted origin\n" +
  "                        (default: http://localhost:3000,http://127.0.0.1:3000 when CONNECTOR_WEB_ORIGIN is unset;\n" +
  "                        none when CONNECTOR_WEB_ORIGIN is set; set empty to disable dev origins)\n" +
  "  PORT                  Loopback connector port from 1 to 65535 (default: 48456)\n" +
  "  AWS_PROFILE           Default credential chain profile used when no explicit profile is selected\n" +
  "  AWS_DEFAULT_PROFILE   Fallback default credential chain profile\n" +
  "  CDK_DEFAULT_REGION    Default region exposed by GET /aws/identity (then AWS_REGION, then eu-west-2)\n" +
  "  AWS_REGION            Fallback default region exposed by GET /aws/identity\n";

const invalidPort = (value: string): ParsedCliArgs => ({
  ok: false,
  error:
    "Invalid --port value: " +
    value +
    " (expected an integer from 1 to 65535)\n" +
    cliUsage,
});

const cliFlagOptions = {
  port: { type: "string" },
  profile: { type: "string" },
  yes: { type: "boolean" },
  open: { type: "boolean" },
  help: { type: "boolean" },
  version: { type: "boolean" },
} as const;

const missingValue = (flag: string): ParsedCliArgs => ({
  ok: false,
  error: "Missing value for " + flag + "\n" + cliUsage,
});

const unknownArgument = (arg: string): ParsedCliArgs => ({
  ok: false,
  error: "Unknown argument: " + arg + "\n" + cliUsage,
});

/**
 * parseArgs rejects separate option values that start with "-" as ambiguous.
 * This CLI accepts single-dash values such as negative numbers ("--port -1")
 * and reports them through port/profile validation instead, while "--" flags
 * remain missing values. Normalize those values to inline form first.
 */
const normalizeOptionValues = (argv: readonly string[]): string[] => {
  const normalized: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv.at(index + 1);
    if (
      (arg === "--port" || arg === "--profile") &&
      next !== undefined &&
      next.startsWith("-") &&
      !next.startsWith("--")
    ) {
      normalized.push(arg + "=" + next);
      index += 1;
    } else {
      normalized.push(arg);
    }
  }
  return normalized;
};

const parseArgsFailure = (error: unknown): ParsedCliArgs => {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  const message = errorMessage(error);

  if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
    if (message.includes("'--port")) {
      return missingValue("--port");
    }
    if (message.includes("'--profile")) {
      return missingValue("--profile");
    }
  }
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    const arg = /Unknown option '([^']+)'/.exec(message)?.[1];
    if (arg !== undefined) {
      return unknownArgument(arg);
    }
  }
  if (code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL") {
    const arg = /Unexpected argument '([^']+)'/.exec(message)?.[1];
    if (arg !== undefined) {
      return unknownArgument(arg);
    }
  }
  return { ok: false, error: message + "\n" + cliUsage };
};

/**
 * Parse CLI flags with node:util.parseArgs. Supports --port, --profile, --yes,
 * --open, --help, and --version; unknown arguments and invalid port/profile
 * values fail clearly instead of being silently ignored.
 */
export const parseCliArgs = (argv: readonly string[]): ParsedCliArgs => {
  let parseResult;
  try {
    parseResult = parseArgs({
      args: normalizeOptionValues(argv),
      options: cliFlagOptions,
      strict: true,
      allowPositionals: false,
      tokens: true,
    });
  } catch (error) {
    return parseArgsFailure(error);
  }

  if (parseResult.tokens.some((token) => token.kind === "option-terminator")) {
    return unknownArgument("--");
  }

  const { port: rawPort, profile: rawProfile } = parseResult.values;

  let port: number | undefined;
  if (rawPort !== undefined) {
    if (rawPort.length === 0) {
      return missingValue("--port");
    }
    const parsedPort = parseConnectorPortInput(rawPort);
    if (Result.isFailure(parsedPort)) {
      return invalidPort(rawPort);
    }
    port = parsedPort.success;
  }

  let profile: string | undefined;
  if (rawProfile !== undefined) {
    const trimmed = rawProfile.trim();
    if (trimmed.length === 0) {
      return missingValue("--profile");
    }
    profile = trimmed;
  }

  return {
    ok: true,
    options: {
      yes: parseResult.values.yes ?? false,
      open: parseResult.values.open ?? false,
      help: parseResult.values.help ?? false,
      version: parseResult.values.version ?? false,
      port,
      profile,
    },
  };
};
