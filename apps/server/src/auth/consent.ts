import { createInterface } from "node:readline";

/**
 * Warning shown before starting the Local connector. Printed to stderr so
 * stdout carries only the startup handoff (connect URL and manual token).
 */
export const consentWarning = (webOrigin: string): string =>
  [
    "WARNING: The Local connector lets the hosted web frontend (" +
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
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  readonly prompt?: string;
}

/**
 * Ask for explicit consent on a terminal or stream. Anything other than an
 * explicit yes (including an empty answer, EOF, or closed input) declines.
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
