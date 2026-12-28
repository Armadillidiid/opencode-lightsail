import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { encodeConnectorFragment } from "@opencode-bazook/contracts";
import { Effect, Layer, Logger, Redacted } from "effect";
import { NodeRuntime } from "@effect/platform-node";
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
import { makeServerLiveForToken } from "./server.ts";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export interface CliOptions {
  readonly yes: boolean;
  readonly open: boolean;
}

export type ParsedCliArgs =
  | { readonly ok: true; readonly options: CliOptions }
  | { readonly ok: false; readonly error: string };

export const cliUsage =
  "Usage: opencode-bazook-connector [--yes] [--open]\n" +
  "  --yes   Skip the interactive consent confirmation (explicit bypass only)\n" +
  "  --open  Open the bare hosted web origin in the default browser (never includes the token)\n";

/**
 * Parse CLI flags. Only --yes and --open are supported; unknown arguments fail
 * clearly instead of being silently ignored.
 */
export const parseCliArgs = (argv: readonly string[]): ParsedCliArgs => {
  let yes = false;
  let open = false;

  for (const arg of argv) {
    if (arg === "--yes") {
      yes = true;
    } else if (arg === "--open") {
      open = true;
    } else {
      return {
        ok: false,
        error: "Unknown argument: " + arg + "\n" + cliUsage,
      };
    }
  }

  return { ok: true, options: { yes, open } };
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

export const openInBrowser = (url: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const { command, args } =
      process.platform === "darwin"
        ? { command: "open", args: [url] }
        : process.platform === "win32"
          ? { command: "cmd", args: ["/c", "start", "", url] }
          : { command: "xdg-open", args: [url] };
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });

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
) => Promise<boolean>;

export interface CliDeps {
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly stderr?: Writable;
  readonly env?: NodeJS.ProcessEnv;
  readonly interactive?: boolean;
  readonly confirm?: ConfirmConsent;
  readonly openUrl?: (url: string) => void | Promise<void>;
  readonly startServer?: (options: StartServerOptions) => Promise<void>;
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

const defaultStartServer = ({
  token,
  config,
}: StartServerOptions): Promise<void> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const settle = (startupError?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (startupError === undefined) {
        resolve();
      } else {
        reject(startupError);
      }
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
      // Effect's server runtime logs "Listening on ..." by default. Route all
      // runtime logs to stderr so stdout remains only the two handoff lines.
      Effect.provideService(Logger.LogToStderr, true),
    );

    NodeRuntime.runMain(program);
  });

export const runCli = async (
  argv: readonly string[],
  deps: CliDeps = {},
): Promise<number> => {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const stdin = deps.stdin ?? process.stdin;
  const env = deps.env ?? process.env;
  const interactive = deps.interactive ?? isInteractiveTerminal(stdin, stderr);
  const confirm = deps.confirm ?? promptConsent;
  const openUrl = deps.openUrl ?? openInBrowser;
  const startServer = deps.startServer ?? defaultStartServer;
  const makeToken = deps.generateToken ?? generateToken;

  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    stderr.write(parsed.error);
    return 2;
  }

  const configResult = await Effect.runPromise(
    loadConnectorConfig(env).pipe(
      Effect.map((config) => ({ ok: true as const, config })),
      Effect.catch((error) =>
        Effect.succeed({
          ok: false as const,
          message: errorMessage(error),
        }),
      ),
    ),
  );
  if (!configResult.ok) {
    stderr.write(
      "Failed to start Local connector: " + configResult.message + "\n",
    );
    return 1;
  }
  const config = configResult.config;

  if (interactive) {
    showClackConsentIntro(stderr, config.webOrigin);
  } else {
    stderr.write(consentWarning(config.webOrigin));
  }
  if (!parsed.options.yes) {
    const accepted = await confirm({
      input: stdin,
      output: stderr,
      webOrigin: config.webOrigin,
      interactive,
    });
    if (!accepted) {
      showConsentDeclined(stderr, interactive);
      return 0;
    }
  }

  const token = makeToken();

  if (interactive) {
    showClackStarting(stderr, config.host, config.port);
  }

  try {
    await startServer({ token, config });
  } catch (error) {
    stderr.write(
      "Failed to start Local connector: " + errorMessage(error) + "\n",
    );
    return 1;
  }

  const tokenValue = Redacted.value(token);
  stdout.write(formatHandoffOutput(config.webOrigin, tokenValue, config.port));

  if (parsed.options.open) {
    try {
      await openUrl(config.webOrigin);
    } catch (error) {
      stderr.write(
        "Warning: failed to open the browser at " +
          config.webOrigin +
          ": " +
          errorMessage(error) +
          "\n",
      );
    }
  }

  return 0;
};
