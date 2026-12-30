import type { Readable, Writable } from "node:stream";
import type { AwsIdentity } from "@opencode-bazook/contracts";
import { Effect, Redacted, Result } from "effect";
import { loadConnectorConfig } from "./config.ts";
import {
  consentWarning,
  promptClackProfile,
  promptConsent,
  showClackConsentIntro,
  showConsentDeclined,
} from "./auth/terminal-prompts.ts";
import {
  showClackConnectBox,
  showClackConnectionStatus,
  showClackServerExited,
  showClackStarting,
  type ClackSpinnerHandle,
} from "./auth/terminal-status.ts";
import { isInteractiveTerminal } from "./auth/terminal-style.ts";
import { normalizeAwsProfile } from "./aws/profile.ts";
import { generateToken } from "./auth/token.ts";
import type { AwsProfilesLoader } from "./aws/auth-plan.ts";
import type { AwsCliRunner } from "./aws/cli.ts";
import { cliUsage, parseCliArgs, type ParsedCliArgs } from "./cli/args.ts";
import { defaultAuthenticate, type CliAuthenticate } from "./cli/auth-flow.ts";
import { openUrlInBrowser } from "./cli/browser.ts";
import { buildHandoffUrl, formatHandoffOutput } from "./cli/handoff.ts";
import {
  defaultStartServer,
  type StartServerOptions,
} from "./cli/server-process.ts";
import { ConnectorVersion } from "./version.ts";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export interface PromptProfileOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly interactive: boolean;
}

export type PromptProfile = (
  options: PromptProfileOptions,
) => Effect.Effect<string | undefined>;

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

const defaultConfirm: ConfirmConsent = (options) =>
  Effect.promise(() => promptConsent(options));

const defaultPromptProfile: PromptProfile = (options) =>
  Effect.promise(() =>
    promptClackProfile({ input: options.input, output: options.output }),
  );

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
  const openUrl = deps.openUrl ?? openUrlInBrowser;
  const startServer = deps.startServer ?? defaultStartServer;
  const makeToken = deps.generateToken ?? generateToken;

  const parsed: ParsedCliArgs = parseCliArgs(argv);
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
  const identity: AwsIdentity = authResult.success;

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
