import { assert, describe, it } from "@effect/vitest";
import { CANCEL_SYMBOL } from "@clack/prompts";
import { decodeConnectorFragment } from "@opencode-bazook/contracts";
import { Effect, Exit, Redacted, Result } from "effect";
import packageJson from "../package.json" with { type: "json" };
import { PassThrough, Writable } from "node:stream";
import {
  clackIntroTitle,
  consentWarning,
  isAffirmativeAnswer,
  promptClackConfirm,
  promptConfirm,
} from "../src/auth/terminal-prompts.ts";
import { cliUsage, parseCliArgs } from "../src/cli/args.ts";
import { buildHandoffUrl } from "../src/cli/handoff.ts";
import { makeServerTeardown } from "../src/cli/server-process.ts";
import { runCli } from "../src/cli.ts";
import {
  createOutput,
  makeDeps,
  makeInteractiveClackDeps,
  testToken,
  withOccupiedPort,
} from "./helpers/cli.ts";

const askPrompt = async (answer: string | undefined): Promise<boolean> => {
  const input = new PassThrough();
  const output = createOutput();
  const result = promptConfirm({
    input,
    output: output.stream,
    prompt: "Continue? ",
  });
  if (answer === undefined) {
    input.end();
  } else {
    input.end(answer);
  }
  return result;
};

describe("CLI argument parsing", () => {
  it("defaults to no bypass, no auto-open, and no info flags", () => {
    assert.deepStrictEqual(parseCliArgs([]), {
      ok: true,
      options: {
        yes: false,
        open: false,
        help: false,
        version: false,
        port: undefined,
        profile: undefined,
      },
    });
  });

  it("parses --yes and --open in any order", () => {
    assert.deepStrictEqual(parseCliArgs(["--open", "--yes"]), {
      ok: true,
      options: {
        yes: true,
        open: true,
        help: false,
        version: false,
        port: undefined,
        profile: undefined,
      },
    });
  });

  it("parses --help and --version", () => {
    assert.deepStrictEqual(parseCliArgs(["--version", "--help"]), {
      ok: true,
      options: {
        yes: false,
        open: false,
        help: true,
        version: true,
        port: undefined,
        profile: undefined,
      },
    });
  });

  it("parses --port <n> and --port=<n>", () => {
    assert.deepStrictEqual(parseCliArgs(["--port", "1234"]), {
      ok: true,
      options: {
        yes: false,
        open: false,
        help: false,
        version: false,
        port: 1234,
        profile: undefined,
      },
    });
    assert.deepStrictEqual(parseCliArgs(["--port=1234"]), {
      ok: true,
      options: {
        yes: false,
        open: false,
        help: false,
        version: false,
        port: 1234,
        profile: undefined,
      },
    });
    assert.deepStrictEqual(parseCliArgs(["--yes", "--port", "1"]), {
      ok: true,
      options: {
        yes: true,
        open: false,
        help: false,
        version: false,
        port: 1,
        profile: undefined,
      },
    });
    assert.deepStrictEqual(parseCliArgs(["--port=65535", "--open"]), {
      ok: true,
      options: {
        yes: false,
        open: true,
        help: false,
        version: false,
        port: 65535,
        profile: undefined,
      },
    });
  });

  it("rejects missing, non-integer, out-of-range, and malformed port values", () => {
    const cases: ReadonlyArray<readonly [ReadonlyArray<string>, string]> = [
      [["--port"], "Missing value for --port"],
      [["--port="], "Missing value for --port"],
      [["--port", "--yes"], "Missing value for --port"],
      [["--port", "0"], "Invalid --port value: 0"],
      [["--port=0"], "Invalid --port value: 0"],
      [["--port", "080"], "Invalid --port value: 080"],
      [["--port=00080"], "Invalid --port value: 00080"],
      [["--port", "65536"], "Invalid --port value: 65536"],
      [["--port=65536"], "Invalid --port value: 65536"],
      [["--port", "abc"], "Invalid --port value: abc"],
      [["--port=abc"], "Invalid --port value: abc"],
      [["--port", "12.5"], "Invalid --port value: 12.5"],
      [["--port", "080"], "Invalid --port value: 080"],
      [["--port=048456"], "Invalid --port value: 048456"],
      [["--port", "1234x"], "Invalid --port value: 1234x"],
      [["--port", "-1"], "Invalid --port value: -1"],
    ];
    for (const [argv, expected] of cases) {
      const parsed = parseCliArgs(argv);
      assert.strictEqual(parsed.ok, false, JSON.stringify(argv));
      if (!parsed.ok) {
        assert.include(parsed.error, expected);
        assert.include(parsed.error, "Usage:");
      }
    }
  });

  it("rejects malformed and unknown port forms", () => {
    const parsed = parseCliArgs(["--port1234"]);
    assert.strictEqual(parsed.ok, false);
    if (!parsed.ok) {
      assert.include(parsed.error, "Unknown argument: --port1234");
    }
    const unknown = parseCliArgs(["--port=1234=5"]);
    assert.strictEqual(unknown.ok, false);
    if (!unknown.ok) {
      assert.include(unknown.error, "Invalid --port value: 1234=5");
    }
  });

  it("rejects unknown arguments clearly", () => {
    const parsed = parseCliArgs(["--host", "0.0.0.0"]);
    assert.strictEqual(parsed.ok, false);
    if (!parsed.ok) {
      assert.include(parsed.error, "Unknown argument: --host");
      assert.include(parsed.error, "Usage:");
    }
  });

  it("documents flags and configured origins in usage", () => {
    assert.include(cliUsage, "Usage: opencode-bazook-connector");
    assert.include(cliUsage, "--port");
    assert.include(cliUsage, "--port <n>");
    assert.include(cliUsage, "--yes");
    assert.include(cliUsage, "--open");
    assert.include(cliUsage, "--help");
    assert.include(cliUsage, "--version");
    assert.include(cliUsage, "CONNECTOR_WEB_ORIGIN");
    assert.include(cliUsage, "CONNECTOR_DEV_ORIGINS");
    assert.include(cliUsage, "http://localhost:3000");
    assert.include(cliUsage, "http://127.0.0.1:3000");
    assert.include(cliUsage, "PORT");
    assert.include(cliUsage, "48456");
  });
});

describe("Consent prompt", () => {
  it("warns about access with one plain sentence", () => {
    const warning = consentWarning("https://app.example.com");
    assert.strictEqual(
      warning,
      "This allows https://app.example.com to access your AWS CLI and any authenticated contexts.",
    );
    assert.notInclude(warning, "WARNING");
    assert.notInclude(warning, "--yes");
  });

  it("accepts only explicit yes answers", () => {
    assert.strictEqual(isAffirmativeAnswer("y"), true);
    assert.strictEqual(isAffirmativeAnswer("YES"), true);
    assert.strictEqual(isAffirmativeAnswer(" yes "), true);
    assert.strictEqual(isAffirmativeAnswer(""), false);
    assert.strictEqual(isAffirmativeAnswer("n"), false);
    assert.strictEqual(isAffirmativeAnswer("no"), false);
    assert.strictEqual(isAffirmativeAnswer("maybe"), false);
  });

  it("prompts accept and decline from stdin", async () => {
    assert.strictEqual(await askPrompt("y\n"), true);
    assert.strictEqual(await askPrompt("yes\n"), true);
    assert.strictEqual(await askPrompt("n\n"), false);
    assert.strictEqual(await askPrompt("\n"), false);
    assert.strictEqual(await askPrompt("maybe\n"), false);
  });

  it("declines on EOF/non-interactive input", async () => {
    assert.strictEqual(await askPrompt(undefined), false);
  });
});

describe("Handoff formatting", () => {
  it("puts token and port in the fragment with no query string", () => {
    const handoffToken = "aZ09_-".repeat(8);
    const handoff = new URL(
      buildHandoffUrl("https://app.example.com", handoffToken, 48456),
    );
    assert.strictEqual(handoff.origin, "https://app.example.com");
    assert.strictEqual(handoff.pathname, "/connect");
    assert.strictEqual(handoff.search, "");
    assert.strictEqual(handoff.searchParams.get("token"), null);
    assert.strictEqual(handoff.hash.startsWith("#token="), true);
    const decoded = decodeConnectorFragment(handoff.hash);
    assert.isTrue(Result.isSuccess(decoded));
    if (Result.isSuccess(decoded)) {
      assert.strictEqual(Redacted.value(decoded.success.token), handoffToken);
      assert.strictEqual(decoded.success.port, 48456);
    }
    assert.isFalse(handoff.toString().includes("?"));
  });
});

describe("server teardown", () => {
  const exitCodeFor = (
    exit: Exit.Exit<unknown, unknown>,
    teardown = makeServerTeardown(),
  ): number => {
    let captured: number | undefined;
    teardown(exit, (code) => {
      captured = code;
    });
    assert.isDefined(captured);
    return captured;
  };

  it("maps Ctrl+C and SIGTERM interrupts to a clean exit 0", () => {
    assert.strictEqual(exitCodeFor(Exit.interrupt(1)), 0);
  });

  it("runs the stopped callback only on interrupt shutdown", () => {
    let stopped = 0;
    const teardown = makeServerTeardown(() => {
      stopped += 1;
    });
    assert.strictEqual(exitCodeFor(Exit.interrupt(1), teardown), 0);
    assert.strictEqual(stopped, 1);
    assert.notStrictEqual(
      exitCodeFor(Exit.fail(new Error("boom")), teardown),
      0,
    );
    assert.strictEqual(stopped, 1);
  });

  it("keeps successful completion at 0 and real failures non-zero", () => {
    assert.strictEqual(exitCodeFor(Exit.succeed("done")), 0);
    assert.notStrictEqual(exitCodeFor(Exit.fail(new Error("boom"))), 0);
  });
});

describe("runCli", () => {
  it("prints usage to stdout and exits 0 for --help without side effects", async () => {
    const harness = makeDeps({
      env: { PORT: "abc" },
      confirm: () =>
        Effect.die(new Error("confirm must not be called for --help")),
    });

    const exitCode = await runCli(["--help"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.stdout.text(), cliUsage);
    assert.strictEqual(harness.stderr.text(), "");
    assert.strictEqual(harness.started.length, 0);
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.deepStrictEqual(harness.opened, []);
  });

  it("prints the package version to stdout and exits 0 for --version", async () => {
    const harness = makeDeps({
      env: { PORT: "abc" },
      confirm: () =>
        Effect.die(new Error("confirm must not be called for --version")),
    });

    const exitCode = await runCli(["--version"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.stdout.text(), packageJson.version + "\n");
    assert.strictEqual(harness.stderr.text(), "");
    assert.strictEqual(harness.started.length, 0);
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.deepStrictEqual(harness.opened, []);
  });

  it("still rejects unknown arguments alongside --help", async () => {
    const harness = makeDeps();

    const exitCode = await runCli(["--help", "--bogus"], harness.deps);

    assert.strictEqual(exitCode, 2);
    assert.strictEqual(harness.stdout.text(), "");
    assert.include(harness.stderr.text(), "Unknown argument: --bogus");
  });

  it("requires consent and starts only after accept", async () => {
    let confirmCalls = 0;
    const harness = makeDeps({
      confirm: () =>
        Effect.sync(() => {
          confirmCalls += 1;
          return true;
        }),
    });

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(confirmCalls, 1);
    assert.strictEqual(harness.started.length, 1);
    assert.strictEqual(harness.tokenCalls(), 1);
    assert.strictEqual(
      harness.stderr.text(),
      consentWarning("https://app.example.com") + "\n",
    );
    const lines = harness.stdout.text().trim().split("\n");
    assert.strictEqual(lines.length, 2);
    assert.strictEqual(lines[1], "Manual token: " + testToken);
    const handoff = new URL(lines[0].replace(/^Connect URL: /, ""));
    assert.strictEqual(handoff.origin, "https://app.example.com");
    assert.strictEqual(handoff.pathname, "/connect");
    assert.strictEqual(handoff.search, "");
    const decoded = decodeConnectorFragment(handoff.hash);
    assert.isTrue(Result.isSuccess(decoded));
    if (Result.isSuccess(decoded)) {
      assert.strictEqual(Redacted.value(decoded.success.token), testToken);
      assert.strictEqual(decoded.success.port, 51000);
    }
    assert.notInclude(harness.stderr.text(), testToken);
    assert.strictEqual(Redacted.value(harness.started[0].token), testToken);
    assert.strictEqual(harness.started[0].config.port, 51000);
    assert.strictEqual(
      harness.started[0].config.webOrigin,
      "https://app.example.com",
    );
  });

  it("emits the handoff only after the server is ready", async () => {
    let markStarted = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release = () => {};
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = makeDeps({
      startServer: () =>
        Effect.promise(async () => {
          markStarted();
          await ready;
        }),
    });

    const running = runCli(["--yes"], harness.deps);
    await started;
    assert.strictEqual(harness.stdout.text(), "");
    release();

    assert.strictEqual(await running, 0);
    assert.include(harness.stdout.text(), "#token=" + testToken);
  });

  it("renders the interactive handoff on stderr only after server readiness", async () => {
    let markStarted = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release = () => {};
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = makeDeps(
      {
        interactive: true,
        startServer: () =>
          Effect.promise(async () => {
            markStarted();
            await ready;
          }),
      },
      { ttyStderr: true },
    );

    const running = runCli(["--yes"], harness.deps);
    await started;
    const before = harness.stderr.text();
    assert.include(before, "Starting the Local connector");
    assert.notInclude(before, "Click to connect");
    assert.notInclude(before, "Listening on:");
    assert.notInclude(before, "Waiting for connection...");
    assert.notInclude(before, testToken);
    assert.strictEqual(harness.stdout.text(), "");
    release();

    assert.strictEqual(await running, 0);
    const after = harness.stderr.text();
    assert.include(after, "Click to connect");
    assert.include(after, "Or paste token manually: " + testToken);
    assert.include(after, "Listening on:");
    assert.include(after, "http://127.0.0.1:51000/");
    assert.include(after, "Waiting for connection...");
    assert.strictEqual(harness.stdout.text(), "");
  });

  it("does not render the interactive handoff or status when startup fails", async () => {
    const harness = makeDeps(
      {
        interactive: true,
        startServer: () => Effect.fail(new Error("address already in use")),
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli(["--yes", "--open"], harness.deps);

    assert.strictEqual(exitCode, 1);
    const stderr = harness.stderr.text();
    assert.strictEqual(harness.stdout.text(), "");
    assert.deepStrictEqual(harness.opened, []);
    assert.include(stderr, "Starting the Local connector");
    assert.include(
      stderr,
      "Failed to start Local connector: address already in use",
    );
    assert.notInclude(stderr, "Click to connect");
    assert.notInclude(stderr, "Listening on:");
    assert.notInclude(stderr, "Waiting for connection...");
    assert.notInclude(stderr, testToken);
  });

  it("passes NO_COLOR through to interactive consent and handoff styling", async () => {
    const harness = makeDeps(
      {
        interactive: true,
        env: {
          PORT: "51000",
          CONNECTOR_WEB_ORIGIN: "https://app.example.com",
          NO_COLOR: "1",
        },
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    const stderr = harness.stderr.text();
    assert.include(stderr, consentWarning("https://app.example.com"));
    assert.include(stderr, "Click to connect");
    assert.include(stderr, "Or paste token manually: " + testToken);
    assert.notInclude(stderr, "\u001b[38;5;214m");
    assert.notInclude(stderr, "\u001b[4;36m");
    assert.notInclude(stderr, "\u001b[2;90m");
    assert.strictEqual(harness.stdout.text(), "");
  });

  it("fails without handoff or browser open when server startup fails", async () => {
    const harness = makeDeps({
      startServer: () => Effect.fail(new Error("address already in use")),
    });

    const exitCode = await runCli(["--yes", "--open"], harness.deps);

    assert.strictEqual(exitCode, 1);
    assert.strictEqual(harness.stdout.text(), "");
    assert.deepStrictEqual(harness.opened, []);
    assert.include(
      harness.stderr.text(),
      "Failed to start Local connector: address already in use",
    );
    assert.notInclude(harness.stderr.text(), testToken);
  });

  it.live("fails without handoff when the configured port is occupied", () =>
    withOccupiedPort((port) =>
      Effect.gen(function* () {
        const harness = makeDeps({
          env: {
            PORT: String(port),
            CONNECTOR_WEB_ORIGIN: "https://app.example.com",
          },
          startServer: undefined,
        });

        const exitCode = yield* Effect.promise(() =>
          runCli(["--yes", "--open"], harness.deps),
        );

        assert.strictEqual(exitCode, 1);
        assert.strictEqual(harness.stdout.text(), "");
        assert.deepStrictEqual(harness.opened, []);
        assert.include(
          harness.stderr.text(),
          "Failed to start Local connector:",
        );
        assert.include(harness.stderr.text(), "EADDRINUSE");
        assert.notInclude(harness.stderr.text(), testToken);
      }),
    ),
  );

  it("declines cleanly without token generation, listener, or stdout", async () => {
    const harness = makeDeps({ confirm: () => Effect.succeed(false) });

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 0);
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.strictEqual(harness.stdout.text(), "");
    assert.include(harness.stderr.text(), "not started");
    assert.notInclude(harness.stderr.text(), testToken);
  });

  it("declines on EOF from default stdin prompt", async () => {
    const input = new PassThrough();
    input.end();
    const harness = makeDeps({ stdin: input, confirm: undefined });

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 0);
    assert.strictEqual(harness.stdout.text(), "");
  });

  it("renders clack intro/warning and accepts interactive clack confirm", async () => {
    let seenInitialValue: boolean | undefined;
    let seenOutput: Writable | undefined;
    const harness = makeDeps(
      {
        interactive: true,
        confirm: (options) =>
          Effect.promise(() =>
            promptClackConfirm(options, async (prompt) => {
              seenInitialValue = prompt.initialValue;
              seenOutput = prompt.output;
              return true;
            }),
          ),
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(seenInitialValue, false);
    assert.strictEqual(seenOutput, harness.stderr.stream);
    assert.strictEqual(harness.started.length, 1);
    assert.strictEqual(harness.tokenCalls(), 1);
    const stderr = harness.stderr.text();
    assert.include(stderr, clackIntroTitle);
    assert.include(stderr, consentWarning("https://app.example.com"));
    assert.include(stderr, "Starting the Local connector");
    assert.include(stderr, "Click to connect");
    assert.include(stderr, "Open: ");
    assert.include(stderr, "#token=" + testToken + "&port=51000");
    assert.include(stderr, "Or paste token manually: " + testToken);
    assert.include(stderr, "Listening on:");
    assert.include(stderr, "http://127.0.0.1:51000/");
    assert.include(stderr, "Waiting for connection...");
    assert.strictEqual(harness.stdout.text(), "");
  });

  it("declines interactive clack confirm without token, listener, or stdout", async () => {
    const harness = makeInteractiveClackDeps(false);

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 0);
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.strictEqual(harness.stdout.text(), "");
    assert.include(harness.stderr.text(), "not started");
    assert.notInclude(harness.stderr.text(), testToken);
  });

  it("treats interactive clack cancel as refusal", async () => {
    const harness = makeInteractiveClackDeps(CANCEL_SYMBOL);

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 0);
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.strictEqual(harness.stdout.text(), "");
    assert.include(harness.stderr.text(), "not started");
    assert.notInclude(harness.stderr.text(), testToken);
  });

  it("--yes skips the interactive clack prompt but still warns on stderr", async () => {
    const harness = makeDeps(
      {
        interactive: true,
        confirm: () =>
          Effect.die(new Error("confirm must not be called with --yes")),
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 1);
    const stderr = harness.stderr.text();
    assert.include(stderr, clackIntroTitle);
    assert.include(stderr, consentWarning("https://app.example.com"));
    assert.include(stderr, "Click to connect");
    assert.include(stderr, "Or paste token manually: " + testToken);
    assert.include(stderr, "Listening on:");
    assert.include(stderr, "http://127.0.0.1:51000/");
    assert.strictEqual(harness.stdout.text(), "");
  });

  it("accepts an explicit yes line from non-TTY piped stdin", async () => {
    const input = new PassThrough();
    input.end("yes\n");
    const harness = makeDeps({
      stdin: input,
      confirm: undefined,
      interactive: false,
    });

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 1);
    assert.strictEqual(harness.tokenCalls(), 1);
    const stderr = harness.stderr.text();
    assert.include(stderr, consentWarning("https://app.example.com"));
    assert.notInclude(stderr, "WARNING");
    assert.notInclude(stderr, clackIntroTitle);
    assert.notInclude(stderr, "Click to connect");
    assert.notInclude(stderr, "Listening on:");
    assert.notInclude(stderr, "Waiting for connection...");
    assert.notInclude(stderr, "\u001b[");
    assert.notInclude(stderr, testToken);
    const lines = harness.stdout.text().trim().split("\n");
    assert.strictEqual(lines.length, 2);
    assert.strictEqual(lines[1], "Manual token: " + testToken);
  });

  it("declines a no line from non-TTY piped stdin without side effects", async () => {
    const input = new PassThrough();
    input.end("no\n");
    const harness = makeDeps({
      stdin: input,
      confirm: undefined,
      interactive: false,
    });

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 0);
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.strictEqual(harness.stdout.text(), "");
    assert.include(harness.stderr.text(), "not started");
    assert.notInclude(harness.stderr.text(), testToken);
  });

  it("--yes bypasses the prompt explicitly", async () => {
    const harness = makeDeps({
      confirm: () =>
        Effect.die(new Error("confirm must not be called with --yes")),
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 1);
    assert.include(harness.stdout.text(), "#token=" + testToken);
  });

  it("defaults the web origin to the local dev origin", async () => {
    const harness = makeDeps({
      env: { PORT: "48456" },
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    const line = harness.stdout.text().trim().split("\n")[0];
    const handoff = new URL(line.replace(/^Connect URL: /, ""));
    assert.strictEqual(handoff.origin, "http://localhost:3000");
    assert.strictEqual(handoff.pathname, "/connect");
    const fragment = new URLSearchParams(handoff.hash.slice(1));
    assert.strictEqual(fragment.get("port"), "48456");
  });

  it("--open opens the bare web origin without token and defaults to no open", async () => {
    const defaultHarness = makeDeps();
    await runCli(["--yes"], defaultHarness.deps);
    assert.deepStrictEqual(defaultHarness.opened, []);

    const openHarness = makeDeps();
    const exitCode = await runCli(["--yes", "--open"], openHarness.deps);
    assert.strictEqual(exitCode, 0);
    assert.deepStrictEqual(openHarness.opened, ["https://app.example.com"]);
    const openedUrl = openHarness.opened[0];
    assert.notInclude(openedUrl, testToken);
    assert.notInclude(openedUrl, "#");
    assert.notInclude(openedUrl, "?");
  });

  it("warns and continues when opening the browser fails", async () => {
    const harness = makeDeps({
      openUrl: () => Effect.fail(new Error("no opener")),
    });

    const exitCode = await runCli(["--yes", "--open"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 1);
    assert.include(harness.stderr.text(), "failed to open the browser");
    assert.include(harness.stdout.text(), "Connect URL:");
  });

  it("fails fast on invalid PORT with the existing error message", async () => {
    const harness = makeDeps({
      env: { PORT: "abc" },
      confirm: () =>
        Effect.die(new Error("confirm must not be called for invalid config")),
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 1);
    assert.strictEqual(harness.started.length, 0);
    assert.strictEqual(harness.stdout.text(), "");
    assert.include(harness.stderr.text(), "PORT");
    assert.include(
      harness.stderr.text(),
      "Expected a string representing a finite number",
    );
  });

  it("uses --port and --port=<n> over PORT for the listener and handoff", async () => {
    for (const args of [
      ["--yes", "--port", "1234"],
      ["--yes", "--port=1234"],
    ]) {
      const harness = makeDeps();

      const exitCode = await runCli(args, harness.deps);

      assert.strictEqual(exitCode, 0);
      assert.strictEqual(harness.started.length, 1);
      assert.strictEqual(harness.started[0].config.port, 1234);
      const lines = harness.stdout.text().trim().split("\n");
      assert.strictEqual(lines.length, 2);
      const handoff = new URL(lines[0].replace(/^Connect URL: /, ""));
      const decoded = decodeConnectorFragment(handoff.hash);
      assert.isTrue(Result.isSuccess(decoded));
      if (Result.isSuccess(decoded)) {
        assert.strictEqual(decoded.success.port, 1234);
      }
      assert.strictEqual(handoff.search, "");
      assert.notInclude(harness.stderr.text(), testToken);
    }
  });

  it("lets --port override an invalid PORT environment value", async () => {
    const harness = makeDeps({
      env: {
        PORT: "abc",
        CONNECTOR_WEB_ORIGIN: "https://app.example.com",
      },
    });

    const exitCode = await runCli(["--yes", "--port", "1234"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started[0].config.port, 1234);
    const line = harness.stdout.text().trim().split("\n")[0];
    const handoff = new URL(line.replace(/^Connect URL: /, ""));
    const fragment = new URLSearchParams(handoff.hash.slice(1));
    assert.strictEqual(fragment.get("port"), "1234");
  });

  it("defaults the port to 48456 when --port and PORT are absent", async () => {
    const harness = makeDeps({
      env: { CONNECTOR_WEB_ORIGIN: "https://app.example.com" },
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started[0].config.port, 48456);
    const line = harness.stdout.text().trim().split("\n")[0];
    const handoff = new URL(line.replace(/^Connect URL: /, ""));
    const fragment = new URLSearchParams(handoff.hash.slice(1));
    assert.strictEqual(fragment.get("port"), "48456");
  });

  it("rejects invalid --port with exit code 2 and no stdout or side effects", async () => {
    for (const args of [
      ["--yes", "--port"],
      ["--yes", "--port=0"],
      ["--yes", "--port", "65536"],
      ["--yes", "--port", "abc"],
      ["--yes", "--port="],
    ]) {
      const harness = makeDeps();

      const exitCode = await runCli(args, harness.deps);

      assert.strictEqual(exitCode, 2, JSON.stringify(args));
      assert.strictEqual(harness.stdout.text(), "");
      assert.strictEqual(harness.started.length, 0);
      assert.strictEqual(harness.tokenCalls(), 0);
      assert.include(harness.stderr.text(), "--port");
      assert.include(harness.stderr.text(), "Usage:");
    }
  });

  it("fails fast on unknown arguments", async () => {
    const harness = makeDeps();

    const exitCode = await runCli(["--bogus", "1234"], harness.deps);

    assert.strictEqual(exitCode, 2);
    assert.strictEqual(harness.started.length, 0);
    assert.strictEqual(harness.stdout.text(), "");
    assert.include(harness.stderr.text(), "Unknown argument: --bogus");
  });
});
