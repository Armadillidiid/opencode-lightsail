/**
 * Terminal status, authentication feedback, and handoff output. This module
 * keeps the @clack/prompts boundary isolated at the CLI entry layer and never
 * exposes tokens outside the interactive stderr handoff box.
 */
import * as p from "@clack/prompts";
import type { Writable } from "node:stream";
import {
  isTtyOutput,
  styleBoldUnderlineCyan,
  styleCyan,
  styleDim,
  styleGreen,
  styleOrange,
} from "./terminal-style.ts";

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
 * callers can tie them to an Effect ensuring/finalizer.
 */
export const createClackAuthSpinner = (
  options: ClackAuthSpinnerOptions,
): ClackAuthSpinner => {
  const enabled = (options.interactive ?? true) && isTtyOutput(options.output);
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
  if (!interactive || !isTtyOutput(output)) {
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
  const leadingNewline = isTtyOutput(output) ? "\n" : "";
  output.write(
    leadingNewline + styleGreen(clackServerExitedMessage, output, env) + "\n",
  );
};
