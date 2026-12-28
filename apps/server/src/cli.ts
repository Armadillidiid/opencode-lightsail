import type { Readable, Writable } from "node:stream";
import { encodeConnectorFragment } from "@opencode-bazook/contracts";
import {
  Cause,
  Effect,
  Layer,
  type PlatformError,
  Redacted,
  Result,
  Runtime,
} from "effect";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ChildProcess } from "effect/process";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { type ConnectorConfigService, loadConnectorConfig } from "./config.ts";
import {
  consentWarning,
  isInteractiveTerminal,
  promptConsent,
  showClackConsentIntro,
  showClackStarting,
  showConsentDeclined,
} from "./auth/consent.ts";
import { generateToken } from "./auth/token.ts";
import { RedactedLoggerLive } from "./http/logging.ts";
import { makeServerLiveForToken } from "./server.ts";
import { ConnectorVersion } from "./version.ts";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export interface CliOptions {
  readonly yes: boolean;
  readonly open: boolean;
  readonly help: boolean;
  readonly version: boolean;
  readonly port: number | undefined;
}

export type ParsedCliArgs =
  | { readonly ok: true; readonly options: CliOptions }
  | { readonly ok: false; readonly error: string };

export const cliUsage =
  "Usage: opencode-bazook-connector [--port <n>] [--yes] [--open] [--help] [--version]\n" +
  "  --port <n>  Loopback connector port from 1 to 65535 (overrides PORT; default: 48456)\n" +
  "  --yes      Skip the interactive consent confirmation (explicit bypass only)\n" +
  "  --open     Open the bare hosted frontend origin in the default browser (never includes the token)\n" +
  "  --help     Print this usage information and exit\n" +
  "  --version  Print the connector version and exit\n" +
  "Environment:\n" +
  "  CONNECTOR_WEB_ORIGIN  Exact hosted frontend origin for the Origin allowlist and handoff URL\n" +
  "                        (default: http://localhost:3000; no path, query, fragment, credentials, or wildcard)\n" +
  "  CONNECTOR_DEV_ORIGINS Comma-separated exact dev origins allowed in addition to the hosted origin\n" +
  "                        (default: http://localhost:3000,http://127.0.0.1:3000 when CONNECTOR_WEB_ORIGIN is unset;\n" +
  "                        none when CONNECTOR_WEB_ORIGIN is set; set empty to disable dev origins)\n" +
  "  PORT                  Loopback connector port from 1 to 65535 (default: 48456)\n";

const invalidPort = (value: string): ParsedCliArgs => ({
  ok: false,
  error:
    "Invalid --port value: " +
    value +
    " (expected an integer from 1 to 65535)\n" +
    cliUsage,
});

const parsePortValue = (value: string): ParsedCliArgs | number => {
  if (!/^[0-9]+$/.test(value)) {
    return invalidPort(value);
  }
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    return invalidPort(value);
  }
  return port;
};

/**
 * Parse CLI flags. Supports --port, --yes, --open, --help, and --version;
 * unknown arguments and invalid port values fail clearly instead of being
 * silently ignored.
 */
export const parseCliArgs = (argv: readonly string[]): ParsedCliArgs => {
  let yes = false;
  let open = false;
  let help = false;
  let version = false;
  let port: number | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--yes") {
      yes = true;
    } else if (arg === "--open") {
      open = true;
    } else if (arg === "--help") {
      help = true;
    } else if (arg === "--version") {
      version = true;
    } else if (arg === "--port") {
      const value = argv.at(index + 1);
      if (value === undefined || value.startsWith("--")) {
        return {
          ok: false,
          error: "Missing value for --port\n" + cliUsage,
        };
      }
      const parsedPort = parsePortValue(value);
      if (typeof parsedPort !== "number") {
        return parsedPort;
      }
      port = parsedPort;
      index += 1;
    } else if (arg.startsWith("--port=")) {
      const value = arg.slice("--port=".length);
      if (value.length === 0) {
        return {
          ok: false,
          error: "Missing value for --port\n" + cliUsage,
        };
      }
      const parsedPort = parsePortValue(value);
      if (typeof parsedPort !== "number") {
        return parsedPort;
      }
      port = parsedPort;
    } else {
      return {
        ok: false,
        error: "Unknown argument: " + arg + "\n" + cliUsage,
      };
    }
  }

  return { ok: true, options: { yes, open, help, version, port } };
};

/**
 * Build the browser handoff URL with token and port in the fragment only.
 * The query string stays empty and the token never reaches the server.
 */
export const buildHandoffUrl = (
  webOrigin: string,
  token: string,
  port: number,
): string => {
  const url = new URL("/connect", webOrigin);
  url.hash = encodeConnectorFragment({
    token: Redacted.make(token),
    port,
  });
  return url.toString();
};

export const formatHandoffOutput = (
  webOrigin: string,
  token: string,
  port: number,
): string =>
  [
    "Connect URL: " + buildHandoffUrl(webOrigin, token, port),
    "Manual token: " + token,
    "",
  ].join("\n");

const browserCommand = (
  url: string,
): { readonly command: string; readonly args: ReadonlyArray<string> } =>
  process.platform === "darwin"
    ? { command: "open", args: [url] }
    : process.platform === "win32"
      ? { command: "cmd", args: ["/c", "start", "", url] }
      : { command: "xdg-open", args: [url] };

/**
 * Open a URL through the platform child-process service. The child is detached
 * and unreferenced before the scope closes so the browser outlives the CLI.
 */
export const openInBrowser = (
  url: string,
): Effect.Effect<void, PlatformError.PlatformError, ChildProcessSpawner> =>
  Effect.gen(function* () {
    const { command, args } = browserCommand(url);
    const child = yield* ChildProcess.make(command, args, {
      detached: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    yield* child.unref;
  }).pipe(Effect.scoped);

export interface StartServerOptions {
  readonly token: Redacted.Redacted<string>;
  readonly config: ConnectorConfigService;
}

export interface ConfirmConsentOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly webOrigin: string;
  readonly interactive: boolean;
}

export type ConfirmConsent = (
  options: ConfirmConsentOptions,
) => Effect.Effect<boolean>;

export interface CliDeps {
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly stderr?: Writable;
  readonly env?: NodeJS.ProcessEnv;
  readonly interactive?: boolean;
  readonly confirm?: ConfirmConsent;
  readonly openUrl?: (url: string) => Effect.Effect<void, unknown>;
  readonly startServer?: (
    options: StartServerOptions,
  ) => Effect.Effect<void, unknown>;
  readonly generateToken?: () => Redacted.Redacted<string>;
}

const startServerProgram = Effect.fn("defaultStartServer")(function* (
  token: Redacted.Redacted<string>,
  config: ConnectorConfigService,
  onStarted: () => void,
) {
  yield* Layer.build(makeServerLiveForToken(token, config));
  yield* Effect.sync(onStarted);
  yield* Effect.never;
});

/**
 * Node process-lifecycle boundary: run the server as the process main fiber so
 * SIGINT/SIGTERM scope finalizers still release the listener, while exposing
 * startup readiness or failure to the Effect CLI program.
 */
const defaultStartServer = ({
  token,
  config,
}: StartServerOptions): Effect.Effect<void, Error> =>
  Effect.callback<void, Error>((resume) => {
    let settled = false;
    const settle = (startupError?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      resume(
        startupError === undefined ? Effect.void : Effect.fail(startupError),
      );
    };

    const program = Effect.scoped(
      startServerProgram(token, config, () => settle()),
    ).pipe(
      Effect.catch((error) =>
        Effect.sync(() =>
          settle(
            error.cause instanceof Error
              ? error.cause
              : new Error(errorMessage(error.cause ?? error)),
          ),
        ),
      ),
      // Fatal causes are reported explicitly to stderr so stdout remains only
      // the two handoff lines; the default runMain reporter writes to stdout.
      Effect.tapCause((cause) =>
        Effect.sync(() => {
          if (Cause.hasInterruptsOnly(cause)) {
            return;
          }
          if (!Runtime.getErrorReported(Cause.squash(cause))) {
            return;
          }
          process.stderr.write(Cause.pretty(cause) + "\n");
        }),
      ),
      // Effect's server runtime logs "Listening on ..." by default. Route all
      // runtime logs through the redacting stderr logger so stdout remains only
      // the two handoff lines and secrets never reach stderr.
      Effect.provide(RedactedLoggerLive),
    );

    NodeRuntime.runMain(program, { disableErrorReporting: true });
  });

const defaultConfirm: ConfirmConsent = (options) =>
  Effect.promise(() => promptConsent(options));

const defaultOpenUrl = (
  url: string,
): Effect.Effect<void, PlatformError.PlatformError> =>
  Effect.provide(openInBrowser(url), NodeServices.layer);

const writeTo = (stream: Writable, text: string): Effect.Effect<void> =>
  Effect.sync(() => {
    stream.write(text);
  });

/**
 * Effect-native CLI workflow. Streams, stdin reading, and process lifecycle are
 * injected at this boundary; the default adapters keep Node process and
 * terminal APIs isolated from the Effect server services.
 */
export const runCliProgram = Effect.fn("runCli")(function* (
  argv: readonly string[],
  deps: CliDeps = {},
) {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const stdin = deps.stdin ?? process.stdin;
  const env = deps.env ?? process.env;
  const interactive = deps.interactive ?? isInteractiveTerminal(stdin, stderr);
  const confirm = deps.confirm ?? defaultConfirm;
  const openUrl = deps.openUrl ?? defaultOpenUrl;
  const startServer = deps.startServer ?? defaultStartServer;
  const makeToken = deps.generateToken ?? generateToken;

  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    yield* writeTo(stderr, parsed.error);
    return 2;
  }
  if (parsed.options.help) {
    yield* writeTo(stdout, cliUsage);
    return 0;
  }
  if (parsed.options.version) {
    yield* writeTo(stdout, ConnectorVersion + "\n");
    return 0;
  }

  const configEnv =
    parsed.options.port === undefined
      ? env
      : { ...env, PORT: String(parsed.options.port) };
  const configResult = yield* Effect.result(loadConnectorConfig(configEnv));
  if (Result.isFailure(configResult)) {
    yield* writeTo(
      stderr,
      "Failed to start Local connector: " +
        errorMessage(configResult.failure) +
        "\n",
    );
    return 1;
  }
  const config = configResult.success;

  if (interactive) {
    yield* Effect.sync(() => showClackConsentIntro(stderr, config.webOrigin));
  } else {
    yield* writeTo(stderr, consentWarning(config.webOrigin));
  }
  if (!parsed.options.yes) {
    const accepted = yield* confirm({
      input: stdin,
      output: stderr,
      webOrigin: config.webOrigin,
      interactive,
    });
    if (!accepted) {
      yield* Effect.sync(() => showConsentDeclined(stderr, interactive));
      return 0;
    }
  }

  const token = makeToken();

  if (interactive) {
    yield* Effect.sync(() =>
      showClackStarting(stderr, config.host, config.port),
    );
  }

  const startResult = yield* Effect.result(startServer({ token, config }));
  if (Result.isFailure(startResult)) {
    yield* writeTo(
      stderr,
      "Failed to start Local connector: " +
        errorMessage(startResult.failure) +
        "\n",
    );
    return 1;
  }

  const tokenValue = Redacted.value(token);
  yield* writeTo(
    stdout,
    formatHandoffOutput(config.webOrigin, tokenValue, config.port),
  );

  if (parsed.options.open) {
    const openResult = yield* Effect.result(openUrl(config.webOrigin));
    if (Result.isFailure(openResult)) {
      yield* writeTo(
        stderr,
        "Warning: failed to open the browser at " +
          config.webOrigin +
          ": " +
          errorMessage(openResult.failure) +
          "\n",
      );
    }
  }

  return 0;
});

/**
 * Promise-facing entrypoint for the process and tests. All CLI work runs in a
 * single Effect program; only this top-level bridge uses runPromise.
 */
export const runCli = (
  argv: readonly string[],
  deps: CliDeps = {},
): Promise<number> => Effect.runPromise(runCliProgram(argv, deps));
