/**
 * Terminal I/O boundary for CLI consent and status output. This module is the
 * intentional Promise/Node-stream adapter for @clack/prompts and node:readline,
 * which own stdin/stderr directly; keep this file isolated from Effect server
 * services and layers. The CLI bridges these functions into its Effect program
 * once, at the terminal boundary.
 */
import * as p from "@clack/prompts";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

/**
 * Warning shown before starting the Local connector. Printed to stderr so
 * stdout carries only the startup handoff (connect URL and manual token).
 */
export const consentWarning = (webOrigin: string): string =>
  "This allows " +
  webOrigin +
  " to access your AWS CLI and any authenticated contexts.";

export const consentPrompt = "Do you accept? [y/N] ";

export const isAffirmativeAnswer = (answer: string): boolean =>
  /^(?:y|yes)$/i.test(answer.trim());

export interface PromptConfirmOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly prompt?: string;
}

/**
 * Ask for explicit consent on a non-interactive stream (pipe, redirect, or
 * non-TTY). Anything other than an explicit yes line declines, including an
 * empty answer, EOF, or closed input. This Promise adapter and its Node stream
 * writes stay confined to the terminal boundary.
 */
export const promptConfirm = ({
  input,
  output,
  prompt = consentPrompt,
}: PromptConfirmOptions): Promise<boolean> =>
  new Promise((resolve) => {
    const rl = createInterface({ input, output });
    let settled = false;

    const finish = (accepted: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      rl.close();
      resolve(accepted);
    };

    rl.once("close", () => finish(false));
    rl.once("SIGINT", () => {
      output.write("\n");
      finish(false);
    });
    rl.question(prompt, (answer) => finish(isAffirmativeAnswer(answer)));
  });

export const clackIntroTitle = "OpenCode Bazook Local connector";
export const clackConfirmMessage = "Do you accept?";
export const consentDeclinedMessage =
  "Consent not granted; Local connector was not started. No token was generated.";

const isTTYOutput = (output: Writable): boolean =>
  "isTTY" in output && output.isTTY === true;

export const isInteractiveTerminal = (
  input: Readable,
  output: Writable,
): boolean => "isTTY" in input && input.isTTY === true && isTTYOutput(output);

/**
 * Custom ANSI styles are only emitted on interactive TTY outputs when
 * NO_COLOR is unset (https://no-color.org/). Everything else stays plain.
 */
export const shouldUseColor = (
  output: Writable,
  env: NodeJS.ProcessEnv = process.env,
): boolean => {
  const noColor = env.NO_COLOR;
  return isTTYOutput(output) && (noColor === undefined || noColor.length === 0);
};

const ansiStyle = (
  code: string,
  text: string,
  output: Writable,
  env: NodeJS.ProcessEnv,
): string =>
  shouldUseColor(output, env) && text.length > 0
    ? "\u001b[" + code + "m" + text + "\u001b[0m"
    : text;

export const styleOrange = (
  text: string,
  output: Writable,
  env: NodeJS.ProcessEnv = process.env,
): string => ansiStyle("38;5;214", text, output, env);

export const styleDim = (
  text: string,
  output: Writable,
  env: NodeJS.ProcessEnv = process.env,
): string => ansiStyle("2", text, output, env);

export const styleBoldUnderlineCyan = (
  text: string,
  output: Writable,
  env: NodeJS.ProcessEnv = process.env,
): string => ansiStyle("1;4;36", text, output, env);

export const styleGreen = (
  text: string,
  output: Writable,
  env: NodeJS.ProcessEnv = process.env,
): string => ansiStyle("32", text, output, env);

export const styleCyan = (
  text: string,
  output: Writable,
  env: NodeJS.ProcessEnv = process.env,
): string => ansiStyle("36", text, output, env);

/**
 * Render the clack intro and security warning to stderr. Never pass stdout:
 * stdout is reserved for the exact two-line handoff with the token.
 */
export const showClackConsentIntro = (
  output: Writable,
  webOrigin: string,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  p.intro(clackIntroTitle, { output });
  p.log.warn(styleOrange(consentWarning(webOrigin), output, env), { output });
};

export type ClackConfirmPrompt = (options: {
  readonly message: string;
  readonly initialValue: boolean;
  readonly input: Readable;
  readonly output: Writable;
}) => Promise<boolean | symbol>;

const defaultClackConfirm: ClackConfirmPrompt = (options) =>
  p.confirm({
    message: options.message,
    initialValue: options.initialValue,
    input: options.input,
    output: options.output,
  });

export interface ClackConfirmOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly message?: string;
}

/**
 * Interactive clack confirmation that defaults to No. Clack cancellation
 * (Escape/Ctrl+C) and an explicit decline both resolve to false.
 */
export const promptClackConfirm = async (
  { input, output, message = clackConfirmMessage }: ClackConfirmOptions,
  confirmPrompt: ClackConfirmPrompt = defaultClackConfirm,
): Promise<boolean> => {
  const result = await confirmPrompt({
    message,
    initialValue: false,
    input,
    output,
  });
  return !p.isCancel(result) && result === true;
};

export const clackProfileMessage = "AWS profile (optional)";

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

export interface ClackTextPromptOptions {
  readonly message: string;
  readonly placeholder?: string;
  readonly initialValue?: string;
  readonly input: Readable;
  readonly output: Writable;
}

export type ClackTextPrompt = (
  options: ClackTextPromptOptions,
) => Promise<string | symbol>;

const defaultClackText: ClackTextPrompt = (options) =>
  p.text({
    message: options.message,
    placeholder: options.placeholder,
    initialValue: options.initialValue,
    input: options.input,
    output: options.output,
  });

export interface ClackProfileOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly message?: string;
}

/**
 * Interactive profile prompt written to stderr. Blank input and clack
 * cancellation resolve to the default credential chain; an explicit profile
 * name such as "default" selects that profile.
 */
export const promptClackProfile = async (
  { input, output, message = clackProfileMessage }: ClackProfileOptions,
  textPrompt: ClackTextPrompt = defaultClackText,
): Promise<string | undefined> => {
  const result = await textPrompt({
    message,
    placeholder: "default credential chain",
    initialValue: "",
    input,
    output,
  });
  if (p.isCancel(result) || typeof result !== "string") {
    return undefined;
  }
  return normalizeAwsProfile(result);
};

export interface ConsentPromptOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly interactive?: boolean;
}

/**
 * Pick the clack confirm for interactive terminals and the readline line
 * prompt fallback for non-TTY/piped/EOF input. Never auto-accepts.
 */
export const promptConsent = ({
  input,
  output,
  interactive = isInteractiveTerminal(input, output),
}: ConsentPromptOptions): Promise<boolean> =>
  interactive
    ? promptClackConfirm({ input, output })
    : promptConfirm({ input, output });

export const showConsentDeclined = (
  output: Writable,
  interactive: boolean,
): void => {
  if (interactive) {
    p.cancel(consentDeclinedMessage, { output });
  } else {
    output.write(consentDeclinedMessage + "\n");
  }
};

/** Status line that does not claim the listener is bound or ready. */
export const showClackStarting = (
  output: Writable,
  host: string,
  port: number,
): void => {
  p.log.step(
    "Starting the Local connector on " + host + ":" + String(port) + ".",
    { output },
  );
};

export const clackAuthCheckingMessage = "Checking AWS authentication...";
export const clackAuthFailedMessage = "AWS authentication failed";
export const clackAuthLoginWarningMessage =
  "Not logged in to AWS. Starting CLI login...";
export const clackAuthenticatedMessage = (arn: string): string =>
  "Authenticated as: " + arn;

export interface ClackSpinnerHandle {
  start(message?: string): void;
  stop(message?: string): void;
  error(message?: string): void;
  clear(): void;
}

export interface ClackAuthSpinnerOptions {
  readonly output: Writable;
  readonly interactive?: boolean;
  readonly spinnerFactory?: (output: Writable) => ClackSpinnerHandle;
}

export interface ClackAuthSpinner {
  readonly start: (message?: string) => void;
  readonly stop: (message?: string) => void;
  readonly error: (message?: string) => void;
  readonly isActive: boolean;
}

const defaultSpinnerFactory = (output: Writable): ClackSpinnerHandle =>
  p.spinner({ output });

/**
 * Interactive auth spinner controller. start() shows
 * "Checking AWS authentication..."; stop() clears it (or prints a final
 * message), and error() terminates it with a failure message. Non-interactive
 * or non-TTY outputs get a no-op controller. Lifecycle calls are idempotent so
 * callers can tie them to a Promise or Effect ensuring/finalizer.
 */
export const createClackAuthSpinner = (
  options: ClackAuthSpinnerOptions,
): ClackAuthSpinner => {
  const enabled = (options.interactive ?? true) && isTTYOutput(options.output);
  const makeSpinner = options.spinnerFactory ?? defaultSpinnerFactory;
  let active = false;
  let current: ClackSpinnerHandle | undefined;

  const start = (message = clackAuthCheckingMessage): void => {
    if (!enabled || active) {
      return;
    }
    const spinner = makeSpinner(options.output);
    spinner.start(message);
    current = spinner;
    active = true;
  };

  const stop = (message?: string): void => {
    if (!active || current === undefined) {
      return;
    }
    const spinner = current;
    current = undefined;
    active = false;
    if (message === undefined || message.length === 0) {
      spinner.clear();
    } else {
      spinner.stop(message);
    }
  };

  const error = (message = clackAuthFailedMessage): void => {
    if (!active || current === undefined) {
      return;
    }
    const spinner = current;
    current = undefined;
    active = false;
    spinner.error(message);
  };

  return {
    start,
    stop,
    error,
    get isActive(): boolean {
      return active;
    },
  };
};

/**
 * Promise adapter that starts the auth spinner before running task, then stops
 * it on success or errors it on rejection. Errors are rethrown unchanged so the
 * caller keeps its existing failure message path.
 */
export const withClackAuthSpinner = async <T>(
  options: ClackAuthSpinnerOptions,
  task: () => Promise<T>,
): Promise<T> => {
  const spinner = createClackAuthSpinner(options);
  spinner.start();
  try {
    const result = await task();
    spinner.stop();
    return result;
  } catch (error) {
    spinner.error();
    throw error;
  }
};

/** Orange warning step shown before starting the interactive CLI login. */
export const showClackLoginWarning = (
  output: Writable,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  p.log.warn(styleOrange(clackAuthLoginWarningMessage, output, env), {
    output,
  });
};

/** Info line shown once the AWS caller identity is known. */
export const showClackAuthenticated = (output: Writable, arn: string): void => {
  p.log.info(clackAuthenticatedMessage(arn), { output });
};

export const clackConnectBoxTitle = "Click to connect";
export const clackConnectOpenPrefix = "Open: ";
export const clackConnectManualTokenPrefix = "Or paste token manually: ";

export interface ShowClackConnectBoxOptions {
  readonly output: Writable;
  readonly handoffUrl: string;
  readonly token: string;
  readonly interactive?: boolean;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Render the final handoff clack note on stderr: a plain/reset title, a bold
 * underlined cyan URL, an empty line, and a dim manual-token row. The token is
 * only written when the output is an interactive TTY and interactive mode was
 * not disabled; callers must keep this helper on stderr and never log the
 * token elsewhere.
 */
export const showClackConnectBox = ({
  output,
  handoffUrl,
  token,
  interactive = true,
  env = process.env,
}: ShowClackConnectBoxOptions): void => {
  if (!interactive || !isTTYOutput(output)) {
    return;
  }
  const content = [
    clackConnectOpenPrefix + styleBoldUnderlineCyan(handoffUrl, output, env),
    "",
    styleDim(clackConnectManualTokenPrefix + token, output, env),
  ].join("\n");
  p.note(content, clackConnectBoxTitle, { output });
};

export const clackListeningPrefix = "➜ Listening on:";
export const clackListeningUrl = (port: number): string =>
  "http://127.0.0.1:" + String(port) + "/";
export const clackListeningMessage = (port: number): string =>
  clackListeningPrefix + " " + clackListeningUrl(port);
export const clackWaitingMessage =
  "Waiting for connection... (Press Ctrl+C to stop)";
export const clackServerExitedMessage = "Server exited successfully.";

/** Post-bind listener status lines, styled only on interactive TTYs. */
export const showClackConnectionStatus = (
  output: Writable,
  port: number,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  output.write(
    styleGreen(clackListeningPrefix, output, env) +
      " " +
      styleCyan(clackListeningUrl(port), output, env) +
      "\n",
  );
  p.log.info(clackWaitingMessage, { output });
};

/** Graceful shutdown line; green on interactive TTYs, plain otherwise. */
export const showClackServerExited = (
  output: Writable,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  // Ctrl+C leaves the terminal cursor right after the echoed "^C"; start the
  // shutdown line on a fresh row so it never renders as "^CServer exited...".
  const leadingNewline = isTTYOutput(output) ? "\n" : "";
  output.write(
    leadingNewline + styleGreen(clackServerExitedMessage, output, env) + "\n",
  );
};
