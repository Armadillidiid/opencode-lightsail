import { assert, describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { AwsAuthError } from "../src/aws/auth.ts";
import { cliUsage, parseCliArgs, runCli } from "../src/cli.ts";
import { defaultIdentity, makeDeps, testToken } from "./helpers/cli.ts";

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
