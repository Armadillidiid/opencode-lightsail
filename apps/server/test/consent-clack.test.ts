import { assert, describe, it } from "@effect/vitest";
import { CANCEL_SYMBOL } from "@clack/prompts";
import { PassThrough, Writable, type Readable } from "node:stream";
import {
  clackConfirmMessage,
  isInteractiveTerminal,
  promptClackConfirm,
  promptConsent,
} from "../src/auth/consent.ts";

const createOutput = () => {
  let text = "";
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      text += String(chunk);
      callback();
    },
  });
  return { stream, text: () => text };
};

describe("clack consent prompt", () => {
  it("detects an interactive terminal only when both streams are TTYs", () => {
    const ttyInput = new PassThrough();
    const ttyOutput = createOutput().stream;
    Object.defineProperty(ttyInput, "isTTY", { value: true });
    Object.defineProperty(ttyOutput, "isTTY", { value: true });

    assert.strictEqual(isInteractiveTerminal(ttyInput, ttyOutput), true);
    assert.strictEqual(
      isInteractiveTerminal(new PassThrough(), ttyOutput),
      false,
    );
    assert.strictEqual(
      isInteractiveTerminal(ttyInput, createOutput().stream),
      false,
    );
  });

  it("accepts clack confirm true and defaults to No", async () => {
    const input = new PassThrough();
    const output = createOutput();
    let seen:
      | {
          readonly message: string;
          readonly initialValue: boolean;
          readonly input: Readable;
          readonly output: Writable;
        }
      | undefined;

    const accepted = await promptClackConfirm(
      { input, output: output.stream },
      async (options) => {
        seen = options;
        return true;
      },
    );

    assert.strictEqual(accepted, true);
    assert.strictEqual(seen?.message, clackConfirmMessage);
    assert.strictEqual(seen?.initialValue, false);
    assert.strictEqual(seen?.input, input);
    assert.strictEqual(seen?.output, output.stream);
  });

  it("treats clack decline as refusal", async () => {
    const accepted = await promptClackConfirm(
      { input: new PassThrough(), output: createOutput().stream },
      async () => false,
    );
    assert.strictEqual(accepted, false);
  });

  it("treats clack cancel as refusal", async () => {
    const accepted = await promptClackConfirm(
      { input: new PassThrough(), output: createOutput().stream },
      async () => CANCEL_SYMBOL,
    );
    assert.strictEqual(accepted, false);
  });

  it("uses the explicit line fallback on non-interactive streams", async () => {
    const input = new PassThrough();
    const output = createOutput();
    const result = promptConsent({ input, output: output.stream });
    input.end("yes\n");
    assert.strictEqual(await result, true);
    assert.include(output.text(), "Start the Local connector?");
  });
});
