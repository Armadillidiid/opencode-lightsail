import { assert, describe, it } from "@effect/vitest";
import { CANCEL_SYMBOL } from "@clack/prompts";
import { PassThrough, Writable, type Readable } from "node:stream";
import {
  clackConfirmMessage,
  clackProfileMessage,
  isInteractiveTerminal,
  normalizeAwsProfile,
  promptClackConfirm,
  promptClackProfile,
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

  it("prompts for an AWS profile on stderr and accepts blank/default", async () => {
    const input = new PassThrough();
    const output = createOutput();
    const seen: Array<{
      readonly message: string;
      readonly input: Readable;
      readonly output: Writable;
    }> = [];

    const answer = await promptClackProfile(
      { input, output: output.stream },
      async (options) => {
        seen.push(options);
        return "  dev  ";
      },
    );
    assert.strictEqual(answer, "dev");
    assert.strictEqual(seen[0]?.message, clackProfileMessage);
    assert.strictEqual(seen[0]?.input, input);
    assert.strictEqual(seen[0]?.output, output.stream);

    const blank = await promptClackProfile(
      { input, output: output.stream },
      async () => "   ",
    );
    assert.strictEqual(blank, undefined);

    const defaulted = await promptClackProfile(
      { input, output: output.stream },
      async () => "default",
    );
    assert.strictEqual(defaulted, "default");

    const cancelled = await promptClackProfile(
      { input, output: output.stream },
      async () => CANCEL_SYMBOL,
    );
    assert.strictEqual(cancelled, undefined);
  });

  it("normalizes AWS profile input", () => {
    assert.strictEqual(normalizeAwsProfile(" work "), "work");
    assert.strictEqual(normalizeAwsProfile(""), undefined);
    assert.strictEqual(normalizeAwsProfile("default"), "default");
    assert.strictEqual(normalizeAwsProfile("DEFAULT"), "DEFAULT");
    assert.strictEqual(normalizeAwsProfile(undefined), undefined);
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
