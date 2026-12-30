import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Redacted } from "effect";
import type { AwsProfilesLoader } from "../src/aws/auth-plan.ts";
import { AwsAuthError } from "../src/aws/auth-parsing.ts";
import type {
  AwsCliResult,
  AwsCliRunOptions,
  AwsCliRunner,
} from "../src/aws/cli.ts";
import type { AwsProfiles } from "../src/aws/profile.ts";
import { cliUsage, parseCliArgs } from "../src/cli/args.ts";
import { runCli, runCliProgram } from "../src/cli.ts";
import { defaultIdentity, makeDeps, testToken } from "./helpers/cli.ts";

const identityJson = JSON.stringify({
  UserId: "AIDEXAMPLE",
  Account: "123456789012",
  Arn: "arn:aws:iam::123456789012:user/operator",
});

const awsOk = (stdout = identityJson): AwsCliResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
});

const awsFailed = (
  stderr = "An error occurred (ExpiredToken)",
): AwsCliResult => ({
  exitCode: 255,
  stdout: "",
  stderr,
});

const loadProfilesFrom =
  (profiles: AwsProfiles): AwsProfilesLoader =>
  () =>
    Effect.succeed(profiles);

type RunnerStep = (
  args: ReadonlyArray<string>,
  options: AwsCliRunOptions | undefined,
  callIndex: number,
) => AwsCliResult;

const makeAwsRunner = (events: string[], step: RunnerStep) => {
  const calls: Array<{
    readonly args: ReadonlyArray<string>;
    readonly options: AwsCliRunOptions | undefined;
  }> = [];
  const runner: AwsCliRunner = (args, options) =>
    Effect.sync(() => {
      const index = calls.length;
      calls.push({ args, options });
      events.push("aws:" + args.join(" "));
      return step(args, options, index);
    });
  return { runner, calls };
};

const makeFakeSpinner = (events: string[]) => ({
  start(message?: string): void {
    events.push("spinner:start:" + (message ?? ""));
  },
  stop(message?: string): void {
    events.push("spinner:stop:" + (message ?? ""));
  },
  error(message?: string): void {
    events.push("spinner:error:" + (message ?? ""));
  },
  clear(): void {
    events.push("spinner:clear");
  },
});

describe("CLI profile argument parsing", () => {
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

  it("documents profile and AWS login guidance in usage", () => {
    assert.include(cliUsage, "--profile <name>");
    assert.include(cliUsage, "--profile=<name>");
    assert.include(cliUsage, "AWS_PROFILE");
    assert.include(cliUsage, "AWS_DEFAULT_PROFILE");
    assert.include(cliUsage, "aws login");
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
    const harness = makeDeps(
      {
        interactive: true,
        promptProfile: () => {
          promptCalls += 1;
          return Effect.succeed(undefined);
        },
        authenticate: (options) => {
          authProfile = options.profile;
          return Effect.succeed(identity);
        },
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli(["--yes", "--profile", "dev"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.strictEqual(promptCalls, 0);
    assert.strictEqual(authProfile, "dev");
    assert.deepStrictEqual(harness.started[0]?.identity, identity);
    assert.strictEqual(harness.stdout.text(), "");
    assert.include(harness.stderr.text(), "Click to connect");
    assert.include(harness.stderr.text(), "Waiting for connection...");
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
    const harness = makeDeps(
      {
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
      },
      { ttyStderr: true },
    );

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
    const harness = makeDeps(
      {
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
      },
      { ttyStderr: true },
    );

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
    const harness = makeDeps(
      {
        interactive: true,
        promptProfile: () => {
          promptCalls += 1;
          return Effect.succeed("unused");
        },
        authenticate: (options) => {
          authProfile = options.profile;
          return Effect.succeed({ ...defaultIdentity, profile: "default" });
        },
      },
      { ttyStderr: true },
    );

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

describe("Interactive AWS authentication steps", () => {
  it("shows the checking spinner and authenticated success step when already authenticated", async () => {
    const events: string[] = [];
    const fake = makeAwsRunner(events, () => awsOk());
    const harness = makeDeps(
      {
        interactive: true,
        authenticate: undefined,
        runAwsCli: fake.runner,
        loadAwsProfiles: loadProfilesFrom({}),
        authSpinnerFactory: () => makeFakeSpinner(events),
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.deepStrictEqual(events, [
      "spinner:start:Checking AWS authentication...",
      "aws:sts get-caller-identity --output json",
      "spinner:clear",
    ]);
    const stderr = harness.stderr.text();
    assert.include(
      stderr,
      "Authenticated as: arn:aws:iam::123456789012:user/operator",
    );
    assert.notInclude(stderr, "Not logged in to AWS. Starting CLI login...");
    assert.include(stderr, "Click to connect");
    assert.include(stderr, "Waiting for connection...");
    assert.strictEqual(harness.stdout.text(), "");
    assert.deepStrictEqual(harness.started[0]?.identity, defaultIdentity);
  });

  it("stops the spinner before login, warns after planning, forwards child output, and rechecks", async () => {
    const events: string[] = [];
    const fake = makeAwsRunner(events, (args, options, index) => {
      if (index === 0) {
        return awsFailed();
      }
      if (args[0] === "login") {
        assert.strictEqual(options?.stdin, "inherit");
        options?.forwardTo?.write("Opening browser for AWS login\n");
        return awsOk("");
      }
      return awsOk();
    });
    const harness = makeDeps(
      {
        interactive: true,
        authenticate: undefined,
        runAwsCli: fake.runner,
        loadAwsProfiles: loadProfilesFrom({
          dev: { region: "eu-west-2" },
        }),
        authSpinnerFactory: () => makeFakeSpinner(events),
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli(["--yes", "--profile", "dev"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.deepStrictEqual(events, [
      "spinner:start:Checking AWS authentication...",
      "aws:sts get-caller-identity --output json --profile dev",
      "spinner:clear",
      "aws:login --profile dev",
      "spinner:start:Checking AWS authentication...",
      "aws:sts get-caller-identity --output json --profile dev",
      "spinner:clear",
    ]);
    const warningIndex = harness.stderr
      .text()
      .indexOf("Not logged in to AWS. Starting CLI login...");
    const loginOutputIndex = harness.stderr
      .text()
      .indexOf("Opening browser for AWS login");
    const authenticatedIndex = harness.stderr
      .text()
      .indexOf("Authenticated as: arn:aws:iam::123456789012:user/operator");
    assert.ok(warningIndex >= 0);
    assert.ok(loginOutputIndex > warningIndex);
    assert.ok(authenticatedIndex > loginOutputIndex);
    assert.strictEqual(
      fake.calls[1]?.options?.forwardTo,
      harness.stderr.stream,
    );
    assert.strictEqual(harness.started[0]?.identity.profile, "dev");
    assert.strictEqual(harness.stdout.text(), "");
  });

  it("fails during missing-profile planning without a login warning or side effects", async () => {
    const events: string[] = [];
    const fake = makeAwsRunner(events, () => awsFailed());
    const harness = makeDeps(
      {
        interactive: true,
        authenticate: undefined,
        runAwsCli: fake.runner,
        loadAwsProfiles: loadProfilesFrom({
          other: { region: "eu-west-2" },
        }),
        authSpinnerFactory: () => makeFakeSpinner(events),
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli(
      ["--yes", "--profile", "missing"],
      harness.deps,
    );

    assert.strictEqual(exitCode, 1);
    assert.deepStrictEqual(events, [
      "spinner:start:Checking AWS authentication...",
      "aws:sts get-caller-identity --output json --profile missing",
      "spinner:error:AWS authentication failed",
    ]);
    const stderr = harness.stderr.text();
    assert.include(stderr, "Failed to start Local connector:");
    assert.include(stderr, 'AWS profile "missing" was not found');
    assert.notInclude(stderr, "Not logged in to AWS. Starting CLI login...");
    assert.notInclude(stderr, "Authenticated as:");
    assert.notInclude(stderr, "Click to connect");
    assert.notInclude(stderr, "Listening on:");
    assert.notInclude(stderr, testToken);
    assert.strictEqual(harness.stdout.text(), "");
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.lengthOf(harness.started, 0);
  });

  it("fails after login without a token, server, or handoff", async () => {
    const events: string[] = [];
    const fake = makeAwsRunner(events, (args, options, index) => {
      if (index === 0) {
        return awsFailed();
      }
      if (args[0] === "login") {
        options?.forwardTo?.write("login child error output\n");
        return awsFailed("login denied");
      }
      return awsOk();
    });
    const harness = makeDeps(
      {
        interactive: true,
        authenticate: undefined,
        runAwsCli: fake.runner,
        loadAwsProfiles: loadProfilesFrom({
          dev: { region: "eu-west-2" },
        }),
        authSpinnerFactory: () => makeFakeSpinner(events),
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli(["--yes", "--profile", "dev"], harness.deps);

    assert.strictEqual(exitCode, 1);
    assert.deepStrictEqual(events, [
      "spinner:start:Checking AWS authentication...",
      "aws:sts get-caller-identity --output json --profile dev",
      "spinner:clear",
      "aws:login --profile dev",
    ]);
    const stderr = harness.stderr.text();
    const warningIndex = stderr.indexOf(
      "Not logged in to AWS. Starting CLI login...",
    );
    const childOutputIndex = stderr.indexOf("login child error output");
    assert.ok(warningIndex >= 0);
    assert.ok(childOutputIndex > warningIndex);
    assert.include(stderr, "Failed to start Local connector:");
    assert.include(stderr, 'aws login failed for profile "dev"');
    assert.notInclude(stderr, "Authenticated as:");
    assert.notInclude(stderr, "Click to connect");
    assert.notInclude(stderr, "Listening on:");
    assert.notInclude(stderr, testToken);
    assert.strictEqual(harness.stdout.text(), "");
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.lengthOf(harness.started, 0);
  });

  it("errors the spinner and fails when the post-login recheck is still unauthenticated", async () => {
    const events: string[] = [];
    const fake = makeAwsRunner(events, (_args, _options, index) => {
      if (index === 0 || index === 2) {
        return awsFailed();
      }
      return awsOk("");
    });
    const harness = makeDeps(
      {
        interactive: true,
        authenticate: undefined,
        runAwsCli: fake.runner,
        loadAwsProfiles: loadProfilesFrom({
          dev: { region: "eu-west-2" },
        }),
        authSpinnerFactory: () => makeFakeSpinner(events),
      },
      { ttyStderr: true },
    );

    const exitCode = await runCli(["--yes", "--profile", "dev"], harness.deps);

    assert.strictEqual(exitCode, 1);
    assert.deepStrictEqual(events, [
      "spinner:start:Checking AWS authentication...",
      "aws:sts get-caller-identity --output json --profile dev",
      "spinner:clear",
      "aws:login --profile dev",
      "spinner:start:Checking AWS authentication...",
      "aws:sts get-caller-identity --output json --profile dev",
      "spinner:error:AWS authentication failed",
    ]);
    const stderr = harness.stderr.text();
    assert.include(stderr, "Not logged in to AWS. Starting CLI login...");
    assert.include(stderr, "Failed to start Local connector:");
    assert.include(stderr, "still failed");
    assert.notInclude(stderr, "Authenticated as:");
    assert.notInclude(stderr, "Click to connect");
    assert.notInclude(stderr, testToken);
    assert.strictEqual(harness.stdout.text(), "");
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.lengthOf(harness.started, 0);
  });

  it("keeps non-interactive auth failures plain with guidance and no spinner or login warning", async () => {
    const events: string[] = [];
    const fake = makeAwsRunner(events, () => awsFailed());
    const harness = makeDeps({
      interactive: false,
      authenticate: undefined,
      runAwsCli: fake.runner,
      loadAwsProfiles: loadProfilesFrom({}),
      authSpinnerFactory: () => makeFakeSpinner(events),
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 1);
    assert.deepStrictEqual(events, [
      "aws:sts get-caller-identity --output json",
    ]);
    const stderr = harness.stderr.text();
    assert.include(stderr, "Failed to start Local connector:");
    assert.include(
      stderr,
      'and no interactive terminal is available to run "aws login"',
    );
    assert.notInclude(stderr, "Not logged in to AWS. Starting CLI login...");
    assert.notInclude(stderr, "Checking AWS authentication...");
    assert.notInclude(stderr, "Authenticated as:");
    assert.notInclude(stderr, "\u001b[");
    assert.notInclude(stderr, testToken);
    assert.strictEqual(harness.stdout.text(), "");
    assert.strictEqual(harness.tokenCalls(), 0);
    assert.lengthOf(harness.started, 0);
  });

  it("keeps non-interactive success output to the exact two-line stdout handoff", async () => {
    const events: string[] = [];
    const fake = makeAwsRunner(events, () => awsOk());
    const harness = makeDeps({
      interactive: false,
      authenticate: undefined,
      runAwsCli: fake.runner,
      loadAwsProfiles: loadProfilesFrom({}),
      authSpinnerFactory: () => makeFakeSpinner(events),
    });

    const exitCode = await runCli(["--yes"], harness.deps);

    assert.strictEqual(exitCode, 0);
    assert.deepStrictEqual(events, [
      "aws:sts get-caller-identity --output json",
    ]);
    assert.strictEqual(
      harness.stderr.text(),
      "This allows https://app.example.com to access your AWS CLI and any authenticated contexts.\n",
    );
    const lines = harness.stdout.text().trim().split("\n");
    assert.lengthOf(lines, 2);
    assert.strictEqual(lines[0].startsWith("Connect URL: "), true);
    assert.strictEqual(lines[1], "Manual token: " + testToken);
    assert.notInclude(harness.stdout.text(), "\u001b[");
    assert.notInclude(harness.stdout.text(), "Listening on:");
    assert.notInclude(harness.stdout.text(), "Waiting for connection...");
  });

  it.effect("stops the auth spinner when authentication is interrupted", () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const started = yield* Deferred.make<void>();
      const harness = makeDeps(
        {
          interactive: true,
          authenticate: undefined,
          runAwsCli: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              const result = yield* Effect.never;
              return result;
            }),
          authSpinnerFactory: () => makeFakeSpinner(events),
        },
        { ttyStderr: true },
      );

      const fiber = yield* Effect.forkChild(
        runCliProgram(["--yes"], harness.deps),
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      assert.deepStrictEqual(events, [
        "spinner:start:Checking AWS authentication...",
        "spinner:clear",
      ]);
      assert.strictEqual(harness.tokenCalls(), 0);
      assert.lengthOf(harness.started, 0);
    }),
  );
});
