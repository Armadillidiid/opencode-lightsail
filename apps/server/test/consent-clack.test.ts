import { assert, describe, it } from "@effect/vitest";
import { CANCEL_SYMBOL } from "@clack/prompts";
import { PassThrough, Writable, type Readable } from "node:stream";
import {
  clackConfirmMessage,
  clackProfileMessage,
  consentPrompt,
  consentWarning,
  createClackAuthSpinner,
  isInteractiveTerminal,
  normalizeAwsProfile,
  promptClackConfirm,
  promptClackProfile,
  promptConsent,
  shouldUseColor,
  showClackAuthenticated,
  showClackConnectBox,
  showClackConnectionStatus,
  showClackConsentIntro,
  showClackLoginWarning,
  styleCyanUnderline,
  styleGray,
  styleOrange,
  withClackAuthSpinner,
} from "../src/auth/consent.ts";

const escape = "\u001b";
const orangeAnsi = (text: string): string =>
  escape + "[38;5;208m" + text + escape + "[0m";
const cyanUnderlineAnsi = (text: string): string =>
  escape + "[4;36m" + text + escape + "[0m";
const grayAnsi = (text: string): string =>
  escape + "[2;90m" + text + escape + "[0m";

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

const createTtyOutput = (columns = 240) => {
  const output = createOutput();
  Object.defineProperty(output.stream, "isTTY", { value: true });
  Object.defineProperty(output.stream, "columns", { value: columns });
  return output;
};

const makeFakeSpinner = (events: string[]) => ({
  start(message?: string): void {
    events.push("start:" + (message ?? ""));
  },
  stop(message?: string): void {
    events.push("stop:" + (message ?? ""));
  },
  error(message?: string): void {
    events.push("error:" + (message ?? ""));
  },
  clear(): void {
    events.push("clear");
  },
});

describe("consent copy", () => {
  it("uses the single-sentence consent warning without WARNING or --yes hints", () => {
    const warning = consentWarning("http://localhost:3000");
    assert.strictEqual(
      warning,
      "This allows http://localhost:3000 to access your AWS CLI and any authenticated contexts.",
    );
    assert.notInclude(warning, "WARNING");
    assert.notInclude(warning, "--yes");
  });

  it("uses the shortened confirmation and optional profile messages", () => {
    assert.strictEqual(consentPrompt, "Do you accept? [y/N] ");
    assert.strictEqual(clackConfirmMessage, "Do you accept?");
    assert.strictEqual(clackProfileMessage, "AWS profile (optional)");
  });
});

describe("terminal styling", () => {
  it("emits orange, cyan underline, and gray/dim only on TTY outputs", () => {
    const tty = createTtyOutput().stream;
    const plain = createOutput().stream;
    assert.strictEqual(shouldUseColor(tty, {}), true);
    assert.strictEqual(shouldUseColor(plain, {}), false);
    assert.strictEqual(styleOrange("warn", tty, {}), orangeAnsi("warn"));
    assert.strictEqual(
      styleCyanUnderline("https://example.test", tty, {}),
      cyanUnderlineAnsi("https://example.test"),
    );
    assert.strictEqual(styleGray("token", tty, {}), grayAnsi("token"));
    assert.strictEqual(styleOrange("warn", plain, {}), "warn");
    assert.strictEqual(styleCyanUnderline("url", plain, {}), "url");
    assert.strictEqual(styleGray("token", plain, {}), "token");
  });

  it("falls back to plain text when NO_COLOR is set", () => {
    const tty = createTtyOutput().stream;
    assert.strictEqual(shouldUseColor(tty, { NO_COLOR: "1" }), false);
    assert.strictEqual(styleOrange("warn", tty, { NO_COLOR: "1" }), "warn");
    assert.strictEqual(
      styleCyanUnderline("url", tty, { NO_COLOR: "1" }),
      "url",
    );
    assert.strictEqual(styleGray("token", tty, { NO_COLOR: "1" }), "token");
    assert.strictEqual(
      styleOrange("warn", tty, { NO_COLOR: "" }),
      orangeAnsi("warn"),
    );
  });
});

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
    assert.strictEqual(seen?.message, "Do you accept?");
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
      readonly placeholder?: string;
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
    assert.strictEqual(seen[0]?.message, "AWS profile (optional)");
    assert.strictEqual(seen[0]?.placeholder, "default credential chain");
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
    assert.include(output.text(), "Do you accept?");
    assert.include(output.text(), "Do you accept? [y/N]");
  });
});

describe("clack consent intro", () => {
  it("renders the intro and orange warning on an interactive TTY", () => {
    const output = createTtyOutput();
    const origin = "http://localhost:3000";
    showClackConsentIntro(output.stream, origin, {});
    const text = output.text();
    assert.include(text, "OpenCode Bazook Local connector");
    assert.include(text, consentWarning(origin));
    assert.include(text, orangeAnsi(consentWarning(origin)));
  });

  it("renders the warning without orange when NO_COLOR is set", () => {
    const output = createTtyOutput();
    const origin = "http://localhost:3000";
    showClackConsentIntro(output.stream, origin, { NO_COLOR: "1" });
    const text = output.text();
    assert.include(text, consentWarning(origin));
    assert.notInclude(text, escape + "[38;5;208m");
  });
});

describe("clack auth status helpers", () => {
  it("drives spinner start/stop/error lifecycle with the checking message", () => {
    const events: string[] = [];
    const tty = createTtyOutput();
    const spinner = createClackAuthSpinner({
      output: tty.stream,
      spinnerFactory: () => makeFakeSpinner(events),
    });
    assert.strictEqual(spinner.isActive, false);
    spinner.start();
    assert.strictEqual(spinner.isActive, true);
    spinner.start();
    assert.deepStrictEqual(events, ["start:Checking AWS authentication..."]);
    spinner.stop();
    assert.strictEqual(spinner.isActive, false);
    assert.deepStrictEqual(events, [
      "start:Checking AWS authentication...",
      "clear",
    ]);
    spinner.stop();
    assert.deepStrictEqual(events, [
      "start:Checking AWS authentication...",
      "clear",
    ]);

    spinner.start();
    spinner.error();
    assert.deepStrictEqual(events, [
      "start:Checking AWS authentication...",
      "clear",
      "start:Checking AWS authentication...",
      "error:AWS authentication failed",
    ]);
  });

  it("is a no-op on non-TTY or non-interactive outputs", () => {
    const events: string[] = [];
    const fake = {
      output: createOutput().stream,
      spinnerFactory: () => makeFakeSpinner(events),
    };
    const nonTty = createClackAuthSpinner(fake);
    nonTty.start();
    nonTty.stop();
    nonTty.error();
    assert.strictEqual(nonTty.isActive, false);
    assert.deepStrictEqual(events, []);

    const disabled = createClackAuthSpinner({
      output: createTtyOutput().stream,
      interactive: false,
      spinnerFactory: () => makeFakeSpinner(events),
    });
    disabled.start();
    assert.strictEqual(disabled.isActive, false);
    assert.deepStrictEqual(events, []);
  });

  it("writes real spinner stop messages to the fake TTY stream", () => {
    const output = createTtyOutput();
    const spinner = createClackAuthSpinner({ output: output.stream });
    spinner.start();
    spinner.stop("Authenticated as: arn:aws:iam::123456789012:user/operator");
    assert.strictEqual(spinner.isActive, false);
    assert.include(
      output.text(),
      "Authenticated as: arn:aws:iam::123456789012:user/operator",
    );
  });

  it("ties spinner completion to a Promise in withClackAuthSpinner", async () => {
    const events: string[] = [];
    const tty = createTtyOutput();
    const result = await withClackAuthSpinner(
      { output: tty.stream, spinnerFactory: () => makeFakeSpinner(events) },
      async () => 42,
    );
    assert.strictEqual(result, 42);
    assert.deepStrictEqual(events, [
      "start:Checking AWS authentication...",
      "clear",
    ]);

    const failureEvents: string[] = [];
    let captured: unknown;
    try {
      await withClackAuthSpinner(
        {
          output: tty.stream,
          spinnerFactory: () => makeFakeSpinner(failureEvents),
        },
        async () => {
          throw new Error("auth failed");
        },
      );
    } catch (error) {
      captured = error;
    }
    assert.instanceOf(captured, Error);
    assert.strictEqual(
      captured instanceof Error ? captured.message : "",
      "auth failed",
    );
    assert.deepStrictEqual(failureEvents, [
      "start:Checking AWS authentication...",
      "error:AWS authentication failed",
    ]);
  });

  it("renders the orange login warning with a NO_COLOR fallback", () => {
    const output = createTtyOutput();
    showClackLoginWarning(output.stream, {});
    assert.include(
      output.text(),
      orangeAnsi("Not logged in to AWS. Starting CLI login..."),
    );

    const plainOutput = createTtyOutput();
    showClackLoginWarning(plainOutput.stream, { NO_COLOR: "1" });
    assert.include(
      plainOutput.text(),
      "Not logged in to AWS. Starting CLI login...",
    );
    assert.notInclude(plainOutput.text(), escape + "[38;5;208m");
  });

  it("renders the authenticated success step with the ARN", () => {
    const output = createOutput();
    showClackAuthenticated(
      output.stream,
      "arn:aws:iam::123456789012:user/operator",
    );
    assert.include(
      output.text(),
      "Authenticated as: arn:aws:iam::123456789012:user/operator",
    );
  });
});

describe("clack connect handoff", () => {
  const handoffUrl =
    "http://localhost:3000/connect#token=secret-token&port=48456";
  const token = "secret-token";

  it("renders the styled box with title, cyan URL, and gray token row", () => {
    const output = createTtyOutput();
    showClackConnectBox({
      output: output.stream,
      handoffUrl,
      token,
      env: {},
    });
    const text = output.text();
    assert.include(text, orangeAnsi("Click to connect"));
    assert.include(text, "Open: " + cyanUnderlineAnsi(handoffUrl));
    assert.include(text, grayAnsi("Or paste token manually: " + token));
  });

  it("renders plain connect box content when NO_COLOR is set", () => {
    const output = createTtyOutput();
    showClackConnectBox({
      output: output.stream,
      handoffUrl,
      token,
      env: { NO_COLOR: "1" },
    });
    const text = output.text();
    assert.include(text, "Click to connect");
    assert.include(text, "Open: " + handoffUrl);
    assert.include(text, "Or paste token manually: " + token);
    assert.notInclude(text, escape + "[38;5;208m");
    assert.notInclude(text, escape + "[4;36m");
    assert.notInclude(text, escape + "[2;90m");
  });

  it("does not render or leak the token without an interactive TTY", () => {
    const plain = createOutput();
    showClackConnectBox({
      output: plain.stream,
      handoffUrl,
      token,
      env: {},
    });
    assert.strictEqual(plain.text(), "");

    const tty = createTtyOutput();
    showClackConnectBox({
      output: tty.stream,
      handoffUrl,
      token,
      interactive: false,
      env: {},
    });
    assert.strictEqual(tty.text(), "");
  });

  it("renders the static listening and waiting status lines", () => {
    const output = createOutput();
    showClackConnectionStatus(output.stream, 48456);
    assert.strictEqual(
      output.text(),
      "➜ Listening on: http://127.0.0.1:48456/\n│\n● Waiting for connection... (Press Ctrl+C to stop)\n",
    );
  });
});
