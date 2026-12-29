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
  [
    "WARNING: The Local connector lets the hosted frontend (" +
      webOrigin +
      ") invoke Local connector operations using this process's credentials and permissions, including future AWS proxy calls.",
    "Only continue if you trust that origin and intend to grant this browser access.",
    "Pass --yes to skip this confirmation on every start.",
    "",
  ].join("\n");

export const consentPrompt = "Start the Local connector? [y/N] ";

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
export const clackConfirmMessage = "Start the Local connector?";
export const consentDeclinedMessage =
  "Consent not granted; Local connector was not started. No token was generated.";

export const isInteractiveTerminal = (
  input: Readable,
  output: Writable,
): boolean =>
  "isTTY" in input &&
  input.isTTY === true &&
  "isTTY" in output &&
  output.isTTY === true;

/**
 * Render the clack intro and security warning to stderr. Never pass stdout:
 * stdout is reserved for the exact two-line handoff with the token.
 */
export const showClackConsentIntro = (
  output: Writable,
  webOrigin: string,
): void => {
  p.intro(clackIntroTitle, { output });
  p.log.warn(consentWarning(webOrigin).trimEnd(), { output });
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

export const clackProfileMessage =
  "AWS profile (leave blank for the default credential chain)";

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
