import type { Readable, Writable } from "node:stream";
import { parseArgs } from "node:util";
import {
  encodeConnectorFragment,
  parseConnectorPortInput,
  type AwsIdentity,
} from "@opencode-bazook/contracts";
import {
  Cause,
  Effect,
  Exit,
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
  promptClackProfile,
  promptConsent,
  showClackConsentIntro,
  showConsentDeclined,
} from "./auth/terminal-prompts.ts";
import {
  createClackAuthSpinner,
  showClackAuthenticated,
  showClackConnectBox,
  showClackConnectionStatus,
  showClackLoginWarning,
  showClackServerExited,
  showClackStarting,
  type ClackSpinnerHandle,
} from "./auth/terminal-status.ts";
import { isInteractiveTerminal } from "./auth/terminal-style.ts";
import { normalizeAwsProfile } from "./aws/profile.ts";
import { generateToken } from "./auth/token.ts";
import {
  checkAwsCallerIdentity,
  makeAwsIdentity,
  recheckAwsCallerIdentity,
  resolveAwsLoginPlan,
  runAwsLogin,
} from "./aws/auth.ts";
import type { AwsProfilesLoader } from "./aws/auth-plan.ts";
import type {
  AwsAuthError,
  AwsCallerIdentity,
  AwsLoginPlan,
} from "./aws/auth-parsing.ts";
import { runAwsCliWithSpawner, type AwsCliRunner } from "./aws/cli.ts";
import type { AwsIdentityService } from "./aws/identity.ts";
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
  readonly identity: AwsIdentityService;
  readonly onStopped?: () => void;
}

export interface PromptProfileOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly interactive: boolean;
}

export type PromptProfile = (
  options: PromptProfileOptions,
) => Effect.Effect<string | undefined>;

export interface CliAuthOptions {
  readonly profile: string | undefined;
  readonly interactive: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly stderr: Writable;
  readonly runAwsCli?: AwsCliRunner;
  readonly loadAwsProfiles?: AwsProfilesLoader;
  readonly authSpinnerFactory?: (output: Writable) => ClackSpinnerHandle;
}

export type CliAuthenticate = (
  options: CliAuthOptions,
) => Effect.Effect<AwsIdentity, AwsAuthError>;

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
  readonly promptProfile?: PromptProfile;
  readonly authenticate?: CliAuthenticate;
  readonly runAwsCli?: AwsCliRunner;
  readonly loadAwsProfiles?: AwsProfilesLoader;
  readonly authSpinnerFactory?: (output: Writable) => ClackSpinnerHandle;
  readonly openUrl?: (url: string) => Effect.Effect<void, unknown>;
  readonly startServer?: (
    options: StartServerOptions,
  ) => Effect.Effect<void, unknown>;
  readonly generateToken?: () => Redacted.Redacted<string>;
}

const startServerProgram = Effect.fn("defaultStartServer")(function* (
  token: Redacted.Redacted<string>,
  config: ConnectorConfigService,
  identity: AwsIdentityService,
  onStarted: () => void,
) {
  yield* Layer.build(makeServerLiveForToken(token, config, identity));
  yield* Effect.sync(onStarted);
  yield* Effect.never;
});

/**
 * Treat SIGINT/SIGTERM shutdown of the long-running server as a clean stop
 * rather than a failed run (Effect's default teardown reports 130). Non-interrupt
 * failures keep the standard error exit-code mapping. The optional callback
 * runs after the server scope has finalized.
 */
export const makeServerTeardown =
  (onStopped?: () => void): Runtime.Teardown =>
  (exit, onExit) => {
    if (Exit.isSuccess(exit)) {
      onExit(0);
      return;
    }
    if (Cause.hasInterruptsOnly(exit.cause)) {
      onStopped?.();
      onExit(0);
      return;
    }
    Runtime.defaultTeardown(exit, onExit);
  };

/**
 * Node process-lifecycle boundary: run the server as the process main fiber so
 * SIGINT/SIGTERM scope finalizers still release the listener, while exposing
 * startup readiness or failure to the Effect CLI program.
 */
const defaultStartServer = ({
  token,
  config,
  identity,
  onStopped,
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
      startServerProgram(token, config, identity, () => settle()),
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

    NodeRuntime.runMain(program, {
      disableErrorReporting: true,
      teardown: makeServerTeardown(onStopped),
    });
  });

const defaultConfirm: ConfirmConsent = (options) =>
  Effect.promise(() => promptConsent(options));

const defaultPromptProfile: PromptProfile = (options) =>
  Effect.promise(() =>
    promptClackProfile({ input: options.input, output: options.output }),
  );

type PreAuthOutcome =
  | { readonly kind: "authenticated"; readonly identity: AwsCallerIdentity }
  | { readonly kind: "login"; readonly plan: AwsLoginPlan };

const withAuthSpinner = <A, E>(
  options: CliAuthOptions,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const spinner = createClackAuthSpinner({
      output: options.stderr,
      interactive: options.interactive,
      spinnerFactory: options.authSpinnerFactory,
    });
    spinner.start();
    return effect.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) {
            spinner.stop();
          } else {
            spinner.error();
          }
        }),
      ),
    );
  });

const authenticateWithPhases = (
  options: CliAuthOptions,
): Effect.Effect<AwsIdentity, AwsAuthError> =>
  Effect.gen(function* () {
    const runAwsCli: AwsCliRunner =
      options.runAwsCli ??
      ((args, runOptions) =>
        Effect.provide(
          runAwsCliWithSpawner(args, {
            ...runOptions,
            env: options.env,
          }),
          NodeServices.layer,
        ));

    const preLoginResult = yield* Effect.result(
      withAuthSpinner(
        options,
        Effect.gen(function* () {
          const checked = yield* checkAwsCallerIdentity({
            profile: options.profile,
            runAwsCli,
          });
          if (checked !== undefined) {
            return {
              kind: "authenticated",
              identity: checked,
            } satisfies PreAuthOutcome;
          }
          const plan = yield* resolveAwsLoginPlan({
            profile: options.profile,
            interactive: options.interactive,
            env: options.env,
            loadAwsProfiles: options.loadAwsProfiles,
          });
          return { kind: "login", plan } satisfies PreAuthOutcome;
        }),
      ),
    );

    if (Result.isFailure(preLoginResult)) {
      return yield* Effect.fail(preLoginResult.failure);
    }

    const outcome = preLoginResult.success;
    if (outcome.kind === "authenticated") {
      if (options.interactive) {
        yield* Effect.sync(() =>
          showClackAuthenticated(options.stderr, outcome.identity.arn),
        );
      }
      return makeAwsIdentity(options.profile, outcome.identity, options.env);
    }

    if (options.interactive) {
      yield* Effect.sync(() =>
        showClackLoginWarning(options.stderr, options.env),
      );
    }
    yield* runAwsLogin({
      plan: outcome.plan,
      runAwsCli,
      forwardOutputTo: options.stderr,
    });
    const rechecked = yield* withAuthSpinner(
      options,
      recheckAwsCallerIdentity({ plan: outcome.plan, runAwsCli }),
    );
    if (options.interactive) {
      yield* Effect.sync(() =>
        showClackAuthenticated(options.stderr, rechecked.arn),
      );
    }
    return makeAwsIdentity(options.profile, rechecked, options.env);
  });

const defaultAuthenticate: CliAuthenticate = (options) =>
  authenticateWithPhases(options);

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
  const promptProfile = deps.promptProfile ?? defaultPromptProfile;
  const authenticate = deps.authenticate ?? defaultAuthenticate;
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
    yield* Effect.sync(() =>
      showClackConsentIntro(stderr, config.webOrigin, env),
    );
  } else {
    yield* writeTo(stderr, consentWarning(config.webOrigin) + "\n");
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

  let profile = normalizeAwsProfile(parsed.options.profile);
  if (parsed.options.profile === undefined && interactive) {
    const prompted = yield* promptProfile({
      input: stdin,
      output: stderr,
      interactive: true,
    });
    profile = normalizeAwsProfile(prompted);
  }

  const authResult = yield* Effect.result(
    authenticate({
      profile,
      interactive,
      env,
      stderr,
      runAwsCli: deps.runAwsCli,
      loadAwsProfiles: deps.loadAwsProfiles,
      authSpinnerFactory: deps.authSpinnerFactory,
    }),
  );
  if (Result.isFailure(authResult)) {
    yield* writeTo(
      stderr,
      "Failed to start Local connector: " +
        errorMessage(authResult.failure) +
        "\n",
    );
    return 1;
  }
  const identity = authResult.success;

  const token = makeToken();

  if (interactive) {
    yield* Effect.sync(() =>
      showClackStarting(stderr, config.host, config.port),
    );
  }

  const startResult = yield* Effect.result(
    startServer({
      token,
      config,
      identity,
      onStopped: () => showClackServerExited(stderr, env),
    }),
  );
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
  if (interactive) {
    const handoffUrl = buildHandoffUrl(
      config.webOrigin,
      tokenValue,
      config.port,
    );
    yield* Effect.sync(() => {
      showClackConnectBox({
        output: stderr,
        handoffUrl,
        token: tokenValue,
        interactive,
        env,
      });
      showClackConnectionStatus(stderr, config.port, env);
    });
  } else {
    yield* writeTo(
      stdout,
      formatHandoffOutput(config.webOrigin, tokenValue, config.port),
    );
  }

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
