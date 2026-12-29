import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import {
  AwsAuthError,
  AwsCliError,
  resolveAwsIdentity,
  type AwsCliResult,
  type AwsCliRunOptions,
  type AwsCliRunner,
} from "../src/aws/auth.ts";

const identityJson = JSON.stringify({
  UserId: "AIDEXAMPLE",
  Account: "123456789012",
  Arn: "arn:aws:iam::123456789012:user/operator",
});

const ok = (stdout = identityJson): AwsCliResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
});

const failed = (stderr = "An error occurred (ExpiredToken)"): AwsCliResult => ({
  exitCode: 255,
  stdout: "",
  stderr,
});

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

interface FakeRunner {
  readonly runner: AwsCliRunner;
  readonly calls: Array<{
    readonly args: ReadonlyArray<string>;
    readonly options: AwsCliRunOptions | undefined;
  }>;
}

const makeRunner = (
  step: (
    args: ReadonlyArray<string>,
    options: AwsCliRunOptions | undefined,
    callIndex: number,
  ) => AwsCliResult | AwsCliError,
): FakeRunner => {
  const calls: FakeRunner["calls"][number][] = [];
  return {
    calls,
    runner: (args, options) =>
      Effect.gen(function* () {
        const index = calls.length;
        calls.push({ args, options });
        const outcome = step(args, options, index);
        if (outcome instanceof AwsCliError) {
          return yield* Effect.fail(outcome);
        }
        return outcome;
      }),
  };
};

const withAwsFiles = <A, E>(
  options: {
    readonly config?: string;
    readonly credentials?: string;
  },
  run: (env: NodeJS.ProcessEnv) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const dir = mkdtempSync(join(tmpdir(), "aws-auth-"));
      const config = join(dir, "config");
      const credentials = join(dir, "credentials");
      writeFileSync(config, options.config ?? "");
      writeFileSync(credentials, options.credentials ?? "");
      const env: NodeJS.ProcessEnv = {
        AWS_CONFIG_FILE: config,
        AWS_SHARED_CREDENTIALS_FILE: credentials,
        HOME: dir,
      };
      return { dir, env };
    }),
    ({ env }) => run(env),
    ({ dir }) =>
      Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );

const expectFailure = (
  effect: Effect.Effect<unknown, unknown>,
  check: (error: AwsAuthError) => void,
) =>
  Effect.gen(function* () {
    const error = yield* effect.pipe(Effect.flip);
    assert.instanceOf(error, AwsAuthError);
    if (error instanceof AwsAuthError) {
      check(error);
    }
  });

describe("resolveAwsIdentity", () => {
  it("uses STS caller identity for an explicit profile", () =>
    withAwsFiles({ config: "[profile dev]\nregion = eu-west-2\n" }, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner(() => ok());
        const identity = yield* resolveAwsIdentity({
          profile: "dev",
          interactive: false,
          env,
          runAwsCli: fake.runner,
        });

        assert.deepStrictEqual(identity, {
          profile: "dev",
          account: "123456789012",
          arn: "arn:aws:iam::123456789012:user/operator",
          defaultRegion: "eu-west-2",
        });
        assert.deepStrictEqual(
          fake.calls.map((call) => call.args),
          [
            [
              "sts",
              "get-caller-identity",
              "--output",
              "json",
              "--profile",
              "dev",
            ],
          ],
        );
      }),
    ));

  it("uses the default credential chain when no profile is selected", () =>
    withAwsFiles({}, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner(() => ok());
        const identity = yield* resolveAwsIdentity({
          interactive: false,
          env,
          runAwsCli: fake.runner,
        });

        assert.strictEqual(identity.profile, null);
        assert.deepStrictEqual(fake.calls[0]?.args, [
          "sts",
          "get-caller-identity",
          "--output",
          "json",
        ]);
      }),
    ));

  it("resolves default region from environment precedence", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = {
        CDK_DEFAULT_REGION: "us-west-2",
        AWS_REGION: "ap-south-1",
        AWS_CONFIG_FILE: "/nonexistent/config",
        AWS_SHARED_CREDENTIALS_FILE: "/nonexistent/credentials",
      };
      const fake = makeRunner(() => ok());
      const identity = yield* resolveAwsIdentity({
        interactive: false,
        env,
        runAwsCli: fake.runner,
      });
      assert.strictEqual(identity.defaultRegion, "us-west-2");
    }));

  it("fails fast without login when an explicit profile is missing", () =>
    withAwsFiles({ config: "[profile other]\nregion = eu-west-2\n" }, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner(() => failed());
        yield* expectFailure(
          resolveAwsIdentity({
            profile: "missing",
            interactive: true,
            env,
            runAwsCli: fake.runner,
          }),
          (error) => {
            assert.include(error.message, 'profile "missing"');
            assert.include(error.message, "not found");
            assert.include(error.message, "AWS config or credentials");
          },
        );
        assert.deepStrictEqual(
          fake.calls.map((call) => call.args.slice(0, 2)),
          [["sts", "get-caller-identity"]],
        );
      }),
    ));

  it("does not run login when non-interactive and fails with guidance", () =>
    withAwsFiles({ config: "[profile dev]\nregion = eu-west-2\n" }, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner(() => failed());
        yield* expectFailure(
          resolveAwsIdentity({
            profile: "dev",
            interactive: false,
            env,
            runAwsCli: fake.runner,
          }),
          (error) => {
            assert.include(error.message, 'profile "dev"');
            assert.include(error.message, "interactive");
            assert.include(error.message, "aws login --profile dev");
          },
        );
        assert.lengthOf(fake.calls, 1);
      }),
    ));

  it("gives default-chain guidance when non-interactive", () =>
    withAwsFiles({}, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner(() => failed());
        yield* expectFailure(
          resolveAwsIdentity({
            interactive: false,
            env,
            runAwsCli: fake.runner,
          }),
          (error) => {
            assert.include(error.message, "default credential chain");
            assert.include(error.message, "aws login");
          },
        );
        assert.lengthOf(fake.calls, 1);
      }),
    ));

  it("runs aws login for an existing profile and re-checks once", () =>
    withAwsFiles({ config: "[profile dev]\nregion = eu-west-2\n" }, (env) =>
      Effect.gen(function* () {
        const output = createOutput();
        const fake = makeRunner((args, options, index) => {
          if (index === 0) return failed();
          if (index === 1) {
            options?.forwardTo?.write("Opening browser for login\n");
            assert.strictEqual(options?.stdin, "inherit");
            return ok("");
          }
          return ok();
        });
        const identity = yield* resolveAwsIdentity({
          profile: "dev",
          interactive: true,
          env,
          runAwsCli: fake.runner,
          forwardOutputTo: output.stream,
        });

        assert.strictEqual(identity.profile, "dev");
        assert.deepStrictEqual(
          fake.calls.map((call) => call.args),
          [
            [
              "sts",
              "get-caller-identity",
              "--output",
              "json",
              "--profile",
              "dev",
            ],
            ["login", "--profile", "dev"],
            [
              "sts",
              "get-caller-identity",
              "--output",
              "json",
              "--profile",
              "dev",
            ],
          ],
        );
        assert.include(output.text(), "Opening browser for login");
      }),
    ));

  it("uses aws sso login for IAM Identity Center profiles", () =>
    withAwsFiles(
      {
        config:
          "[profile corp]\nsso_session = work\n[sso-session work]\nsso_start_url = https://example.awsapps.com/start\n",
      },
      (env) =>
        Effect.gen(function* () {
          const fake = makeRunner((_args, _options, index) =>
            index === 0 ? failed() : ok(),
          );
          yield* resolveAwsIdentity({
            profile: "corp",
            interactive: true,
            env,
            runAwsCli: fake.runner,
          });
          assert.deepStrictEqual(fake.calls[1]?.args, [
            "sso",
            "login",
            "--profile",
            "corp",
          ]);
        }),
    ));

  it("uses aws sso login for an SSO profile selected by AWS_PROFILE in the default chain", () =>
    withAwsFiles(
      {
        config:
          "[profile corp]\nsso_start_url = https://example.awsapps.com/start\n",
      },
      (env) =>
        Effect.gen(function* () {
          const fake = makeRunner((_args, _options, index) =>
            index === 0 ? failed() : ok(),
          );
          const identity = yield* resolveAwsIdentity({
            interactive: true,
            env: { ...env, AWS_PROFILE: "corp" },
            runAwsCli: fake.runner,
          });
          assert.strictEqual(identity.profile, null);
          assert.deepStrictEqual(fake.calls[1]?.args, [
            "sso",
            "login",
            "--profile",
            "corp",
          ]);
        }),
    ));

  it("uses aws sso login for an SSO profile selected by AWS_DEFAULT_PROFILE", () =>
    withAwsFiles(
      {
        config:
          "[profile corp]\nsso_start_url = https://example.awsapps.com/start\n",
      },
      (env) =>
        Effect.gen(function* () {
          const fake = makeRunner((_args, _options, index) =>
            index === 0 ? failed() : ok(),
          );
          yield* resolveAwsIdentity({
            interactive: true,
            env: { ...env, AWS_DEFAULT_PROFILE: "corp" },
            runAwsCli: fake.runner,
          });
          assert.deepStrictEqual(fake.calls[1]?.args, [
            "sso",
            "login",
            "--profile",
            "corp",
          ]);
        }),
    ));

  it("uses aws sso login for an SSO default section in the default chain", () =>
    withAwsFiles(
      {
        config: "[default]\nsso_account_id = 123456789012\n",
      },
      (env) =>
        Effect.gen(function* () {
          const fake = makeRunner((_args, _options, index) =>
            index === 0 ? failed() : ok(),
          );
          yield* resolveAwsIdentity({
            interactive: true,
            env,
            runAwsCli: fake.runner,
          });
          assert.deepStrictEqual(fake.calls[1]?.args, [
            "sso",
            "login",
            "--profile",
            "default",
          ]);
        }),
    ));

  it("selects the [default] profile for an explicit --profile default even when AWS_PROFILE is set", () =>
    withAwsFiles(
      {
        config:
          "[default]\nregion = eu-west-2\n[profile corp]\nregion = us-east-1\n",
      },
      (env) =>
        Effect.gen(function* () {
          const fake = makeRunner(() => ok());
          const identity = yield* resolveAwsIdentity({
            profile: "default",
            interactive: false,
            env: { ...env, AWS_PROFILE: "corp" },
            runAwsCli: fake.runner,
          });
          assert.strictEqual(identity.profile, "default");
          assert.deepStrictEqual(fake.calls[0]?.args, [
            "sts",
            "get-caller-identity",
            "--output",
            "json",
            "--profile",
            "default",
          ]);
        }),
    ));

  it("runs aws login for the default chain when interactive", () =>
    withAwsFiles({}, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner((_args, _options, index) =>
          index === 0 ? failed() : ok(),
        );
        const identity = yield* resolveAwsIdentity({
          interactive: true,
          env,
          runAwsCli: fake.runner,
        });
        assert.strictEqual(identity.profile, null);
        assert.deepStrictEqual(fake.calls[1]?.args, ["login"]);
      }),
    ));

  it("aborts when login fails and still forwards login output", () =>
    withAwsFiles({ config: "[profile dev]\n" }, (env) =>
      Effect.gen(function* () {
        const output = createOutput();
        const fake = makeRunner((_args, options, index) => {
          if (index === 0) return failed();
          options?.forwardTo?.write("Login failed output\n");
          return failed("login failed");
        });
        yield* expectFailure(
          resolveAwsIdentity({
            profile: "dev",
            interactive: true,
            env,
            runAwsCli: fake.runner,
            forwardOutputTo: output.stream,
          }),
          (error) => {
            assert.include(error.message, 'profile "dev"');
            assert.include(error.message, "aws login");
            assert.include(error.message, "failed");
          },
        );
        assert.lengthOf(fake.calls, 2);
        assert.include(output.text(), "Login failed output");
      }),
    ));

  it("still aborts when the post-login re-check fails", () =>
    withAwsFiles({ config: "[profile dev]\n" }, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner((_args, _options, index) =>
          index === 1 ? ok("") : failed(),
        );
        yield* expectFailure(
          resolveAwsIdentity({
            profile: "dev",
            interactive: true,
            env,
            runAwsCli: fake.runner,
          }),
          (error) => {
            assert.include(error.message, "still failed");
            assert.include(error.message, "aws login");
          },
        );
        assert.lengthOf(fake.calls, 3);
        assert.deepStrictEqual(fake.calls[2]?.args.slice(0, 2), [
          "sts",
          "get-caller-identity",
        ]);
      }),
    ));

  it("fails with actionable guidance when the AWS CLI is missing", () =>
    withAwsFiles({ config: "[profile dev]\n" }, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner(
          () =>
            new AwsCliError({
              kind: "unavailable",
              message: "spawn aws ENOENT",
            }),
        );
        yield* expectFailure(
          resolveAwsIdentity({
            profile: "dev",
            interactive: false,
            env,
            runAwsCli: fake.runner,
          }),
          (error) => {
            assert.include(error.message, "AWS CLI");
            assert.include(error.message, "not found");
            assert.include(error.message, "Install AWS CLI v2");
          },
        );
      }),
    ));

  it("fails with upgrade guidance when aws login is unsupported", () =>
    withAwsFiles({ config: "[profile dev]\n" }, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner((_args, _options, index) =>
          index === 0
            ? failed()
            : {
                exitCode: 252,
                stdout: "",
                stderr:
                  "aws: error: argument operation: Invalid choice: 'login'",
              },
        );
        yield* expectFailure(
          resolveAwsIdentity({
            profile: "dev",
            interactive: true,
            env,
            runAwsCli: fake.runner,
          }),
          (error) => {
            assert.include(error.message, "aws login");
            assert.include(error.message, "Upgrade");
            assert.include(error.message, "AWS CLI v2");
          },
        );
        assert.lengthOf(fake.calls, 2);
      }),
    ));

  it("fails clearly when STS returns malformed JSON", () =>
    withAwsFiles({}, (env) =>
      Effect.gen(function* () {
        const fake = makeRunner(() => ok("not-json"));
        yield* expectFailure(
          resolveAwsIdentity({
            interactive: false,
            env,
            runAwsCli: fake.runner,
          }),
          (error) => {
            assert.include(error.message, "unexpected");
          },
        );
      }),
    ));
});
