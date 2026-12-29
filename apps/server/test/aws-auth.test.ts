import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import {
  AwsAuthError,
  AwsCliError,
  checkAwsCallerIdentity,
  makeAwsIdentity,
  recheckAwsCallerIdentity,
  resolveAwsIdentity,
  resolveAwsLoginPlan,
  runAwsLogin,
  type AwsCliResult,
  type AwsCliRunOptions,
  type AwsCliRunner,
  type AwsLoginPlan,
  type AwsProfilesLoader,
  type ResolveAwsIdentityOptions,
} from "../src/aws/auth.ts";
import type { AwsProfiles } from "../src/aws/profile.ts";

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

const devProfiles: AwsProfiles = {
  dev: { region: "eu-west-2" },
};

const loadProfilesFrom =
  (profiles: AwsProfiles): AwsProfilesLoader =>
  () =>
    Effect.succeed(profiles);

const resolveWithProfiles = (
  profiles: AwsProfiles,
  options: Omit<ResolveAwsIdentityOptions, "loadAwsProfiles">,
) =>
  resolveAwsIdentity({
    ...options,
    loadAwsProfiles: loadProfilesFrom(profiles),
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

const withTempAwsFiles = <A, E>(
  options: {
    readonly config?: string;
    readonly credentials?: string;
  },
  run: (env: NodeJS.ProcessEnv) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const dir = await mkdtemp(join(tmpdir(), "aws-auth-"));
      const config = join(dir, "config");
      const credentials = join(dir, "credentials");
      await Promise.all([
        writeFile(config, options.config ?? ""),
        writeFile(credentials, options.credentials ?? ""),
      ]);
      const env: NodeJS.ProcessEnv = {
        AWS_CONFIG_FILE: config,
        AWS_SHARED_CREDENTIALS_FILE: credentials,
        HOME: dir,
      };
      return { dir, env };
    }),
    ({ env }) => run(env),
    ({ dir }) =>
      Effect.promise(() => rm(dir, { recursive: true, force: true })),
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
    Effect.gen(function* () {
      const fake = makeRunner(() => ok());
      const identity = yield* resolveWithProfiles(devProfiles, {
        profile: "dev",
        interactive: false,
        env: {},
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
    }));

  it("uses the default credential chain when no profile is selected", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => ok());
      const identity = yield* resolveWithProfiles(
        {},
        {
          interactive: false,
          env: {},
          runAwsCli: fake.runner,
        },
      );

      assert.strictEqual(identity.profile, null);
      assert.deepStrictEqual(fake.calls[0]?.args, [
        "sts",
        "get-caller-identity",
        "--output",
        "json",
      ]);
    }));

  it("resolves default region from environment precedence", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = {
        CDK_DEFAULT_REGION: "us-west-2",
        AWS_REGION: "ap-south-1",
      };
      const fake = makeRunner(() => ok());
      const identity = yield* resolveWithProfiles(
        {},
        {
          interactive: false,
          env,
          runAwsCli: fake.runner,
        },
      );
      assert.strictEqual(identity.defaultRegion, "us-west-2");
    }));

  it("fails fast without login when an explicit profile is missing", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => failed());
      yield* expectFailure(
        resolveWithProfiles(
          { other: { region: "eu-west-2" } },
          {
            profile: "missing",
            interactive: true,
            env: {},
            runAwsCli: fake.runner,
          },
        ),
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
    }));

  it("does not run login when non-interactive and fails with guidance", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => failed());
      yield* expectFailure(
        resolveWithProfiles(devProfiles, {
          profile: "dev",
          interactive: false,
          env: {},
          runAwsCli: fake.runner,
        }),
        (error) => {
          assert.include(error.message, 'profile "dev"');
          assert.include(error.message, "interactive");
          assert.include(error.message, "aws login --profile dev");
        },
      );
      assert.lengthOf(fake.calls, 1);
    }));

  it("gives default-chain guidance when non-interactive", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => failed());
      yield* expectFailure(
        resolveWithProfiles(
          {},
          {
            interactive: false,
            env: {},
            runAwsCli: fake.runner,
          },
        ),
        (error) => {
          assert.include(error.message, "default credential chain");
          assert.include(error.message, "aws login");
        },
      );
      assert.lengthOf(fake.calls, 1);
    }));

  it("suggests aws sso login when non-interactive for an explicit SSO profile", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => failed());
      yield* expectFailure(
        resolveWithProfiles(
          { corp: { sso_start_url: "https://example.awsapps.com/start" } },
          {
            profile: "corp",
            interactive: false,
            env: {},
            runAwsCli: fake.runner,
          },
        ),
        (error) => {
          assert.include(error.message, 'profile "corp"');
          assert.include(error.message, "interactive");
          assert.include(error.message, "aws sso login --profile corp");
          assert.notInclude(error.message, "aws login");
        },
      );
      assert.lengthOf(fake.calls, 1);
    }));

  it("suggests aws sso login when non-interactive for a default-chain SSO profile", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => failed());
      yield* expectFailure(
        resolveWithProfiles(
          { corp: { sso_region: "eu-west-2" } },
          {
            interactive: false,
            env: { AWS_PROFILE: "corp" },
            runAwsCli: fake.runner,
          },
        ),
        (error) => {
          assert.include(error.message, "default credential chain");
          assert.include(error.message, "aws sso login --profile corp");
          assert.notInclude(error.message, "aws login");
        },
      );
      assert.lengthOf(fake.calls, 1);
    }));

  it("runs aws login for an existing profile and re-checks once", () =>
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
      const identity = yield* resolveWithProfiles(devProfiles, {
        profile: "dev",
        interactive: true,
        env: {},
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
    }));

  it("uses aws sso login for IAM Identity Center profiles", () =>
    Effect.gen(function* () {
      const fake = makeRunner((_args, _options, index) =>
        index === 0 ? failed() : ok(),
      );
      yield* resolveWithProfiles(
        {
          corp: { sso_session: "work" },
          "sso-session.work": {
            sso_start_url: "https://example.awsapps.com/start",
          },
        },
        {
          profile: "corp",
          interactive: true,
          env: {},
          runAwsCli: fake.runner,
        },
      );
      assert.deepStrictEqual(fake.calls[1]?.args, [
        "sso",
        "login",
        "--profile",
        "corp",
      ]);
    }));

  it("uses aws sso login for an SSO profile selected by AWS_PROFILE in the default chain", () =>
    Effect.gen(function* () {
      const fake = makeRunner((_args, _options, index) =>
        index === 0 ? failed() : ok(),
      );
      const identity = yield* resolveWithProfiles(
        { corp: { sso_start_url: "https://example.awsapps.com/start" } },
        {
          interactive: true,
          env: { AWS_PROFILE: "corp" },
          runAwsCli: fake.runner,
        },
      );
      assert.strictEqual(identity.profile, null);
      assert.deepStrictEqual(fake.calls[1]?.args, [
        "sso",
        "login",
        "--profile",
        "corp",
      ]);
    }));

  it("uses aws sso login for an SSO profile selected by AWS_DEFAULT_PROFILE", () =>
    Effect.gen(function* () {
      const fake = makeRunner((_args, _options, index) =>
        index === 0 ? failed() : ok(),
      );
      yield* resolveWithProfiles(
        { corp: { sso_start_url: "https://example.awsapps.com/start" } },
        {
          interactive: true,
          env: { AWS_DEFAULT_PROFILE: "corp" },
          runAwsCli: fake.runner,
        },
      );
      assert.deepStrictEqual(fake.calls[1]?.args, [
        "sso",
        "login",
        "--profile",
        "corp",
      ]);
    }));

  it("uses aws sso login for an SSO default section in the default chain", () =>
    Effect.gen(function* () {
      const fake = makeRunner((_args, _options, index) =>
        index === 0 ? failed() : ok(),
      );
      yield* resolveWithProfiles(
        { default: { sso_account_id: "123456789012" } },
        {
          interactive: true,
          env: {},
          runAwsCli: fake.runner,
        },
      );
      assert.deepStrictEqual(fake.calls[1]?.args, [
        "sso",
        "login",
        "--profile",
        "default",
      ]);
    }));

  it.live(
    "loads profile config from real files through the default loader",
    () =>
      withTempAwsFiles(
        {
          config: ["[profile corp]", "sso_region = eu-west-2"].join("\n"),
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
      ),
  );

  it("selects the [default] profile for an explicit --profile default even when AWS_PROFILE is set", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => ok());
      const identity = yield* resolveWithProfiles(
        {
          default: { region: "eu-west-2" },
          corp: { region: "us-east-1" },
        },
        {
          profile: "default",
          interactive: false,
          env: { AWS_PROFILE: "corp" },
          runAwsCli: fake.runner,
        },
      );
      assert.strictEqual(identity.profile, "default");
      assert.deepStrictEqual(fake.calls[0]?.args, [
        "sts",
        "get-caller-identity",
        "--output",
        "json",
        "--profile",
        "default",
      ]);
    }));

  it("runs aws login for the default chain when interactive", () =>
    Effect.gen(function* () {
      const fake = makeRunner((_args, _options, index) =>
        index === 0 ? failed() : ok(),
      );
      const identity = yield* resolveWithProfiles(
        {},
        {
          interactive: true,
          env: {},
          runAwsCli: fake.runner,
        },
      );
      assert.strictEqual(identity.profile, null);
      assert.deepStrictEqual(fake.calls[1]?.args, ["login"]);
    }));

  it("aborts when login fails and still forwards login output", () =>
    Effect.gen(function* () {
      const output = createOutput();
      const fake = makeRunner((_args, options, index) => {
        if (index === 0) return failed();
        options?.forwardTo?.write("Login failed output\n");
        return failed("login failed");
      });
      yield* expectFailure(
        resolveWithProfiles(devProfiles, {
          profile: "dev",
          interactive: true,
          env: {},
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
    }));

  it("still aborts when the post-login re-check fails", () =>
    Effect.gen(function* () {
      const fake = makeRunner((_args, _options, index) =>
        index === 1 ? ok("") : failed(),
      );
      yield* expectFailure(
        resolveWithProfiles(devProfiles, {
          profile: "dev",
          interactive: true,
          env: {},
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
    }));

  it("fails with actionable guidance when the AWS CLI is missing", () =>
    Effect.gen(function* () {
      const fake = makeRunner(
        () =>
          new AwsCliError({
            kind: "unavailable",
            message: "spawn aws ENOENT",
          }),
      );
      yield* expectFailure(
        resolveWithProfiles(devProfiles, {
          profile: "dev",
          interactive: false,
          env: {},
          runAwsCli: fake.runner,
        }),
        (error) => {
          assert.include(error.message, "AWS CLI");
          assert.include(error.message, "not found");
          assert.include(error.message, "Install AWS CLI v2");
        },
      );
    }));

  it("fails with upgrade guidance when aws login is unsupported", () =>
    Effect.gen(function* () {
      const fake = makeRunner((_args, _options, index) =>
        index === 0
          ? failed()
          : {
              exitCode: 252,
              stdout: "",
              stderr: "aws: error: argument operation: Invalid choice: 'login'",
            },
      );
      yield* expectFailure(
        resolveWithProfiles(devProfiles, {
          profile: "dev",
          interactive: true,
          env: {},
          runAwsCli: fake.runner,
        }),
        (error) => {
          assert.include(error.message, "aws login");
          assert.include(error.message, "Upgrade");
          assert.include(error.message, "AWS CLI v2");
        },
      );
      assert.lengthOf(fake.calls, 2);
    }));

  it("fails clearly when STS returns malformed JSON", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => ok("not-json"));
      yield* expectFailure(
        resolveWithProfiles(devProfiles, {
          interactive: false,
          env: {},
          runAwsCli: fake.runner,
        }),
        (error) => {
          assert.include(error.message, "unexpected");
        },
      );
    }));
});

describe("AWS auth phases", () => {
  it("checks caller identity and returns the parsed account and arn", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => ok());
      const identity = yield* checkAwsCallerIdentity({
        profile: "dev",
        runAwsCli: fake.runner,
      });
      assert.deepStrictEqual(identity, {
        account: "123456789012",
        arn: "arn:aws:iam::123456789012:user/operator",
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
    }));

  it("returns undefined from caller identity check when unauthenticated", () =>
    Effect.gen(function* () {
      const fake = makeRunner(() => failed());
      const identity = yield* checkAwsCallerIdentity({
        runAwsCli: fake.runner,
      });
      assert.strictEqual(identity, undefined);
      assert.deepStrictEqual(fake.calls[0]?.args, [
        "sts",
        "get-caller-identity",
        "--output",
        "json",
      ]);
    }));

  it("maps caller identity check spawn and malformed response failures", () =>
    Effect.gen(function* () {
      const missing = makeRunner(
        () =>
          new AwsCliError({
            kind: "unavailable",
            message: "spawn aws ENOENT",
          }),
      );
      yield* expectFailure(
        checkAwsCallerIdentity({ profile: "dev", runAwsCli: missing.runner }),
        (error) => {
          assert.include(error.message, "AWS CLI");
          assert.include(error.message, "Install AWS CLI v2");
        },
      );

      const malformed = makeRunner(() => ok("not-json"));
      yield* expectFailure(
        checkAwsCallerIdentity({ runAwsCli: malformed.runner }),
        (error) => {
          assert.include(error.message, "unexpected");
        },
      );
    }));

  it("resolves a login plan without running login", () =>
    Effect.gen(function* () {
      const plan = yield* resolveAwsLoginPlan({
        profile: "dev",
        interactive: true,
        env: {},
        loadAwsProfiles: loadProfilesFrom(devProfiles),
      });
      assert.deepStrictEqual(plan, {
        profile: "dev",
        effectiveProfile: "dev",
        useSso: false,
        command: "aws login",
        args: ["login", "--profile", "dev"],
      });
    }));

  it("resolves an SSO login plan for an explicit profile", () =>
    Effect.gen(function* () {
      const plan = yield* resolveAwsLoginPlan({
        profile: "corp",
        interactive: true,
        env: {},
        loadAwsProfiles: loadProfilesFrom({
          corp: { sso_start_url: "https://example.awsapps.com/start" },
        }),
      });
      assert.strictEqual(plan.useSso, true);
      assert.strictEqual(plan.command, "aws sso login");
      assert.deepStrictEqual(plan.args, ["sso", "login", "--profile", "corp"]);
    }));

  it("resolves a default-chain SSO plan from AWS_PROFILE", () =>
    Effect.gen(function* () {
      const plan = yield* resolveAwsLoginPlan({
        interactive: true,
        env: { AWS_PROFILE: "corp" },
        loadAwsProfiles: loadProfilesFrom({
          corp: { sso_region: "eu-west-2" },
        }),
      });
      assert.strictEqual(plan.profile, undefined);
      assert.strictEqual(plan.effectiveProfile, "corp");
      assert.strictEqual(plan.useSso, true);
      assert.strictEqual(plan.command, "aws sso login");
      assert.deepStrictEqual(plan.args, ["sso", "login", "--profile", "corp"]);
    }));

  it("rejects a missing explicit profile during login planning", () =>
    Effect.gen(function* () {
      yield* expectFailure(
        resolveAwsLoginPlan({
          profile: "missing",
          interactive: true,
          env: {},
          loadAwsProfiles: loadProfilesFrom({
            other: { region: "eu-west-2" },
          }),
        }),
        (error) => {
          assert.include(error.message, 'profile "missing"');
          assert.include(error.message, "not found");
        },
      );
    }));

  it("rejects non-interactive login during planning with guidance", () =>
    Effect.gen(function* () {
      yield* expectFailure(
        resolveAwsLoginPlan({
          profile: "dev",
          interactive: false,
          env: {},
          loadAwsProfiles: loadProfilesFrom(devProfiles),
        }),
        (error) => {
          assert.include(error.message, 'profile "dev"');
          assert.include(error.message, "interactive");
          assert.include(error.message, "aws login --profile dev");
        },
      );
    }));

  it("runs a login plan with inherited stdin and forwarded output", () =>
    Effect.gen(function* () {
      const output = createOutput();
      const fake = makeRunner((_args, options) => {
        assert.strictEqual(options?.stdin, "inherit");
        options?.forwardTo?.write("Opening browser for login\n");
        return ok("");
      });
      const plan: AwsLoginPlan = {
        profile: "dev",
        effectiveProfile: "dev",
        useSso: false,
        command: "aws login",
        args: ["login", "--profile", "dev"],
      };
      yield* runAwsLogin({
        plan,
        runAwsCli: fake.runner,
        forwardOutputTo: output.stream,
      });
      assert.deepStrictEqual(
        fake.calls.map((call) => call.args),
        [["login", "--profile", "dev"]],
      );
      assert.include(output.text(), "Opening browser for login");
    }));

  it("maps login plan unsupported and failed results to actionable errors", () =>
    Effect.gen(function* () {
      const plan: AwsLoginPlan = {
        profile: "dev",
        effectiveProfile: "dev",
        useSso: false,
        command: "aws login",
        args: ["login", "--profile", "dev"],
      };
      const unsupported = makeRunner(() => ({
        exitCode: 252,
        stdout: "",
        stderr: "aws: error: argument operation: Invalid choice: 'login'",
      }));
      yield* expectFailure(
        runAwsLogin({ plan, runAwsCli: unsupported.runner }),
        (error) => {
          assert.include(error.message, "aws login");
          assert.include(error.message, "Upgrade");
        },
      );

      const failedLogin = makeRunner(() => failed("login failed"));
      yield* expectFailure(
        runAwsLogin({ plan, runAwsCli: failedLogin.runner }),
        (error) => {
          assert.include(error.message, 'profile "dev"');
          assert.include(error.message, "aws login");
          assert.include(error.message, "exit code 255");
        },
      );
    }));

  it("re-checks identity and fails when authentication is still missing", () =>
    Effect.gen(function* () {
      const plan: AwsLoginPlan = {
        profile: "dev",
        effectiveProfile: "dev",
        useSso: false,
        command: "aws login",
        args: ["login", "--profile", "dev"],
      };
      const okFake = makeRunner(() => ok());
      const rechecked = yield* recheckAwsCallerIdentity({
        plan,
        runAwsCli: okFake.runner,
      });
      assert.strictEqual(
        rechecked.arn,
        "arn:aws:iam::123456789012:user/operator",
      );

      const failedFake = makeRunner(() => failed());
      yield* expectFailure(
        recheckAwsCallerIdentity({ plan, runAwsCli: failedFake.runner }),
        (error) => {
          assert.include(error.message, "still failed");
          assert.include(error.message, "aws login");
          assert.include(error.message, 'profile "dev"');
        },
      );
    }));

  it("builds the connector identity payload with default region precedence", () => {
    const identity = makeAwsIdentity(
      undefined,
      {
        account: "123456789012",
        arn: "arn:aws:iam::123456789012:user/operator",
      },
      { AWS_REGION: "ap-south-1" },
    );
    assert.deepStrictEqual(identity, {
      profile: null,
      account: "123456789012",
      arn: "arn:aws:iam::123456789012:user/operator",
      defaultRegion: "ap-south-1",
    });
  });
});
