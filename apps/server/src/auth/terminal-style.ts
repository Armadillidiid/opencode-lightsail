/**
 * TTY and NO_COLOR-gated ANSI styling for CLI output. These helpers only touch
 * injected Node streams and carry no Effect or clack dependencies; the
 * terminal UI modules isolate interactive libraries at the CLI boundary.
 */
import type { Readable, Writable } from "node:stream";

export const isTtyOutput = (output: Writable): boolean =>
  "isTTY" in output && output.isTTY === true;

export const isInteractiveTerminal = (
  input: Readable,
  output: Writable,
): boolean => "isTTY" in input && input.isTTY === true && isTtyOutput(output);

/**
 * Custom ANSI styles are only emitted on interactive TTY outputs when
 * NO_COLOR is unset (https://no-color.org/). Everything else stays plain.
 */
export const shouldUseColor = (
  output: Writable,
  env: NodeJS.ProcessEnv = process.env,
): boolean => {
  const noColor = env.NO_COLOR;
  return isTtyOutput(output) && (noColor === undefined || noColor.length === 0);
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
