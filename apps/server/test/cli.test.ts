import { assert, describe, it } from "@effect/vitest";
import { CANCEL_SYMBOL } from "@clack/prompts";
import { decodeConnectorFragment } from "@opencode-bazook/contracts";
import { Effect, Redacted, Result } from "effect";
import packageJson from "../package.json" with { type: "json" };
import { createServer, type Server } from "node:net";
import { PassThrough, Writable } from "node:stream";
import { AwsAuthError } from "../src/aws/auth.ts";
import {
  clackIntroTitle,
  consentWarning,
  isAffirmativeAnswer,
  promptClackConfirm,
  promptConfirm,
} from "../src/auth/consent.ts";
import {
  buildHandoffUrl,
  cliUsage,
  parseCliArgs,
  runCli,
  type CliDeps,
  type StartServerOptions,
} from "../src/cli.ts";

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

const testToken = "test-token-abc123";

const defaultIdentity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "eu-west-2",
} as const;

const withOccupiedPort = <A, E>(
  use: (port: number) => Effect.Effect<A, E>,
): Effect.Effect<A, E | Error> =>
  Effect.acquireUseRelease(
    Effect.callback<{ readonly server: Server; readonly port: number }, Error>(
      (resume) => {
        const server = createServer();
        server.once("error", (error) => resume(Effect.fail(error)));
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          if (address === null || typeof address === "string") {
            server.close();
            resume(Effect.fail(new Error("Expected an inet address")));
            return;
          }
          resume(Effect.succeed({ server, port: address.port }));
        });
      },
    ),
    ({ port }) => use(port),
    ({ server }) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );

const makeDeps = (overrides: Partial<CliDeps> = {}) => {
  const stdout = createOutput();
  const stderr = createOutput();
  const started: StartServerOptions[] = [];
  const opened: string[] = [];
  let tokenCalls = 0;
  const deps: CliDeps = {
    stdin: new PassThrough(),
    stdout: stdout.stream,
    stderr: stderr.stream,
    env: {
      PORT: "51000",
      CONNECTOR_WEB_ORIGIN: "https://app.example.com",
    },
    confirm: () => Effect.succeed(true),
    openUrl: (url) =>
      Effect.sync(() => {
        opened.push(url);
      }),
    startServer: (options) =>
      Effect.sync(() => {
        started.push(options);
      }),
    generateToken: () => {
      tokenCalls += 1;
      return Redacted.make(testToken);
    },
    promptProfile: () => Effect.succeed(undefined),
    authenticate: () => Effect.succeed(defaultIdentity),
    ...overrides,
  };
  return {
    deps,
    stdout,
    stderr,
    started,
    opened,
    tokenCalls: () => tokenCalls,
  };
};

const makeInteractiveClackDeps = (outcome: boolean | symbol) =>
  makeDeps({
    interactive: true,
    confirm: (options) =>
      Effect.promise(() => promptClackConfirm(options, async () => outcome)),
  });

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

  it("parses --profile <name> and --profile=<name>", () => {
    assert.deepStrictEqual(parseCliArgs(["--profile", "dev"]), {
      ok: true,
      options: {
        yes: false,
        open: false,
        help: false,
        version: false,
        port: undefined,
        profile: "dev",
      },
    });
    assert.deepStrictEqual(parseCliArgs(["--profile=prod", "--yes"]), {
      ok: true,
      options: {
        yes: true,
        open: false,
        help: false,
        version: false,
        port: undefined,
        profile: "prod",
      },
    });
    assert.deepStrictEqual(parseCliArgs(["--profile", "default"]), {
      ok: true,
      options: {
        yes: false,
        open: false,
        help: false,
        version: false,
        port: undefined,
        profile: "default",
      },
    });
  });

  it("rejects missing --profile values", () => {
    for (const argv of [
      ["--profile"],
      ["--profile="],
      ["--profile=   "],
      ["--profile", "--yes"],
    ]) {
      const parsed = parseCliArgs(argv);
      assert.strictEqual(parsed.ok, false, JSON.stringify(argv));
      if (!parsed.ok) {
        assert.include(parsed.error, "Missing value for --profile");
        assert.include(parsed.error, "Usage:");
      }
    }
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
    assert.include(cliUsage, "--profile <name>");
    assert.include(cliUsage, "--profile=<name>");
    assert.include(cliUsage, "AWS_PROFILE");
    assert.include(cliUsage, "AWS_DEFAULT_PROFILE");
    assert.include(cliUsage, "aws login");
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
  it("warns about access with this process's credentials", () => {
    const warning = consentWarning("https://app.example.com");
    assert.include(warning, "WARNING");
    assert.include(warning, "hosted frontend");
    assert.include(warning, "https://app.example.com");
    assert.include(warning, "credentials");
    assert.include(warning, "permissions");
    assert.include(warning, "--yes");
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
    assert.include(harness.stderr.text(), "WARNING");
    assert.include(harness.stderr.text(), "credentials");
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
    const harness = makeDeps({
      interactive: true,
      confirm: (options) =>
        Effect.promise(() =>
          promptClackConfirm(options, async (prompt) => {
            seenInitialValue = prompt.initialValue;
            seenOutput = prompt.output;
            return true;
          }),
        ),
    });

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(seenInitialValue, false);
    assert.strictEqual(seenOutput, harness.stderr.stream);
    assert.strictEqual(harness.started.length, 1);
    assert.strictEqual(harness.tokenCalls(), 1);
    assert.include(harness.stderr.text(), clackIntroTitle);
    assert.include(harness.stderr.text(), "WARNING");
    assert.include(harness.stderr.text(), "Starting the Local connector");
    assert.notInclude(harness.stderr.text(), testToken);
    const lines = harness.stdout.text().trim().split("\n");
    assert.strictEqual(lines.length, 2);
    assert.strictEqual(lines[0].startsWith("Connect URL: "), true);
    assert.strictEqual(lines[1], "Manual token: " + testToken);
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
    const harness = makeDeps({
      interactive: true,
      confirm: () =>
        Effect.die(new Error("confirm must not be called with --yes")),
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(harness.started.length, 1);
    assert.include(harness.stderr.text(), clackIntroTitle);
    assert.include(harness.stderr.text(), "WARNING");
    assert.notInclude(harness.stderr.text(), testToken);
    assert.include(harness.stdout.text(), "#token=" + testToken);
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
    assert.include(harness.stderr.text(), "WARNING");
    assert.notInclude(harness.stderr.text(), clackIntroTitle);
    assert.notInclude(harness.stderr.text(), testToken);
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

describe("AWS profile and auth gate", () => {
  it("uses --profile instead of prompting and passes identity to the server", async () => {
    const identity = {
      profile: "dev",
      account: "111122223333",
      arn: "arn:aws:iam::111122223333:user/dev",
      defaultRegion: "us-east-1",
    } as const;
    let authProfile: string | undefined;
    let promptCalls = 0;
    const harness = makeDeps({
      interactive: true,
      promptProfile: () => {
        promptCalls += 1;
        return Effect.succeed(undefined);
      },
      authenticate: (options) => {
        authProfile = options.profile;
        return Effect.succeed(identity);
      },
    });

    const exitCode = await runCli(["--yes", "--profile", "dev"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(promptCalls, 0);
    assert.strictEqual(authProfile, "dev");
    assert.deepStrictEqual(harness.started[0]?.identity, identity);
    const lines = harness.stdout.text().trim().split("\n");
    assert.lengthOf(lines, 2);
  });

  it("--yes skips consent but still prompts for a profile on a TTY", async () => {
    const events: string[] = [];
    const identity = {
      profile: "prompted",
      account: "111122223333",
      arn: "arn:aws:iam::111122223333:user/prompted",
      defaultRegion: "eu-west-2",
    } as const;
    let promptOptions:
      | {
          readonly interactive: boolean;
          readonly input: unknown;
          readonly output: unknown;
        }
      | undefined;
    const harness = makeDeps({
      interactive: true,
      confirm: () =>
        Effect.die(new Error("consent must be skipped with --yes")),
      promptProfile: (options) => {
        events.push("prompt");
        promptOptions = options;
        return Effect.succeed(" prompted ");
      },
      authenticate: () => {
        events.push("auth");
        return Effect.succeed(identity);
      },
      generateToken: () => {
        events.push("token");
        return Redacted.make(testToken);
      },
      startServer: (options) => {
        events.push("start");
        harness.started.push(options);
        return Effect.void;
      },
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.deepStrictEqual(events, ["prompt", "auth", "token", "start"]);
    assert.strictEqual(promptOptions?.interactive, true);
    assert.strictEqual(promptOptions?.output, harness.stderr.stream);
    assert.strictEqual(harness.started[0]?.identity.profile, "prompted");
  });

  it("runs consent, profile prompt, auth, token, and server in order", async () => {
    const events: string[] = [];
    let authProfile: string | undefined = "unexpected";
    const harness = makeDeps({
      interactive: true,
      confirm: () => {
        events.push("consent");
        return Effect.succeed(true);
      },
      promptProfile: () => {
        events.push("prompt");
        return Effect.succeed("   ");
      },
      authenticate: (options) => {
        events.push("auth");
        authProfile = options.profile;
        return Effect.succeed(defaultIdentity);
      },
      generateToken: () => {
        events.push("token");
        return Redacted.make(testToken);
      },
      startServer: (options) => {
        events.push("start");
        harness.started.push(options);
        return Effect.void;
      },
    });

    const exitCode = await runCli([], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.deepStrictEqual(events, [
      "consent",
      "prompt",
      "auth",
      "token",
      "start",
    ]);
    assert.strictEqual(authProfile, undefined);
    assert.strictEqual(harness.started.length, 1);
  });

  it("non-interactive mode never prompts for a profile", async () => {
    let authProfile: string | undefined = "unexpected";
    const harness = makeDeps({
      interactive: false,
      promptProfile: () =>
        Effect.die(new Error("prompt must not run non-interactively")),
      authenticate: (options) => {
        authProfile = options.profile;
        assert.strictEqual(options.interactive, false);
        return Effect.succeed(defaultIdentity);
      },
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(authProfile, undefined);
    assert.lengthOf(harness.started, 1);
  });

  it("passes an explicit --profile=default as the default profile and skips the prompt", async () => {
    let promptCalls = 0;
    let authProfile: string | undefined = "unexpected";
    const harness = makeDeps({
      interactive: true,
      promptProfile: () => {
        promptCalls += 1;
        return Effect.succeed("unused");
      },
      authenticate: (options) => {
        authProfile = options.profile;
        return Effect.succeed({ ...defaultIdentity, profile: "default" });
      },
    });

    const exitCode = await runCli(["--yes", "--profile=default"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(promptCalls, 0);
    assert.strictEqual(authProfile, "default");
    assert.strictEqual(harness.started[0]?.identity.profile, "default");
  });

  it("aborts on auth failure before token, server, or handoff", async () => {
    const harness = makeDeps({
      authenticate: () =>
        Effect.fail(
          new AwsAuthError({ message: "AWS profile missing was not found" }),
        ),
    });

    const exitCode = await runCli(["--yes", "--open"], harness.deps);

    assert.strictEqual(exitCode, 1);
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.lengthOf(harness.started, 0);
    assert.strictEqual(harness.stdout.text(), "");
    assert.deepStrictEqual(harness.opened, []);
    assert.include(harness.stderr.text(), "Failed to start Local connector:");
    assert.include(harness.stderr.text(), "AWS profile missing was not found");
    assert.notInclude(harness.stderr.text(), testToken);
  });

  it("keeps login output on stderr and stdout to the two handoff lines", async () => {
    const harness = makeDeps({
      authenticate: (options) => {
        options.stderr.write("Opening browser for AWS login\n");
        assert.strictEqual(options.interactive, false);
        return Effect.succeed(defaultIdentity);
      },
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.include(harness.stderr.text(), "Opening browser for AWS login");
    const lines = harness.stdout.text().trim().split("\n");
    assert.strictEqual(lines.length, 2);
    assert.include(lines[0], "Connect URL: ");
    assert.strictEqual(lines[1], "Manual token: " + testToken);
  });
});
