import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import {
  checkAwsCallerIdentity,
  makeAwsIdentity,
  recheckAwsCallerIdentity,
  resolveAwsLoginPlan,
  runAwsLogin,
} from "../src/aws/auth.ts";
import type { AwsProfilesLoader } from "../src/aws/auth-plan.ts";
import { AwsAuthError, type AwsLoginPlan } from "../src/aws/auth-parsing.ts";
import {
  AwsCliError,
  type AwsCliResult,
  type AwsCliRunOptions,
  type AwsCliRunner,
} from "../src/aws/cli.ts";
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

const loadProfilesFrom =
  (profiles: AwsProfiles): AwsProfilesLoader =>
  () =>
    Effect.succeed(profiles);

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

describe("AWS auth phases", () => {
  it.effect(
    "checks caller identity and returns the parsed account and arn",
    () =>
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
      }),
  );

  it.effect(
    "returns undefined from caller identity check when unauthenticated",
    () =>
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
      }),
  );

  it.effect(
    "maps caller identity check spawn and malformed response failures",
    () =>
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
      }),
  );

  it.effect("resolves a login plan through the injected profile loader", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { AWS_PROFILE: "corp" };
      let loadedEnv: NodeJS.ProcessEnv | undefined;
      const plan = yield* resolveAwsLoginPlan({
        interactive: true,
        env,
        loadAwsProfiles: (loadEnv) => {
          loadedEnv = loadEnv;
          return Effect.succeed({
            corp: { sso_region: "eu-west-2" },
          });
        },
      });
      assert.strictEqual(loadedEnv, env);
      assert.deepStrictEqual(plan, {
        profile: undefined,
        effectiveProfile: "corp",
        useSso: true,
        command: "aws sso login",
        args: ["sso", "login", "--profile", "corp"],
      });
    }),
  );

  it.effect("propagates login plan failures from profile decisions", () =>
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
    }),
  );

  it.effect("propagates profile loader failures", () =>
    expectFailure(
      resolveAwsLoginPlan({
        interactive: true,
        env: {},
        loadAwsProfiles: () =>
          Effect.fail(new AwsAuthError({ message: "profile loader failed" })),
      }),
      (error) => {
        assert.strictEqual(error.message, "profile loader failed");
      },
    ),
  );

  it.live(
    "loads profile config from real files through the default loader",
    () =>
      withTempAwsFiles(
        {
          config: ["[profile corp]", "sso_region = eu-west-2"].join("\n"),
        },
        (env) =>
          Effect.gen(function* () {
            const plan = yield* resolveAwsLoginPlan({
              profile: "corp",
              interactive: true,
              env,
            });
            assert.strictEqual(plan.useSso, true);
            assert.deepStrictEqual(plan.args, [
              "sso",
              "login",
              "--profile",
              "corp",
            ]);
          }),
      ),
  );

  it.effect("runs a login plan with inherited stdin and forwarded output", () =>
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
    }),
  );

  it.effect(
    "maps login plan unsupported and failed results to actionable errors",
    () =>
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
      }),
  );

  it.effect(
    "re-checks identity and fails when authentication is still missing",
    () =>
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
      }),
  );

  it("builds the connector identity payload with profile and default region precedence", () => {
    const callerIdentity = {
      account: "123456789012",
      arn: "arn:aws:iam::123456789012:user/operator",
    };
    assert.deepStrictEqual(
      makeAwsIdentity(undefined, callerIdentity, { AWS_REGION: "ap-south-1" }),
      {
        profile: null,
        account: "123456789012",
        arn: "arn:aws:iam::123456789012:user/operator",
        defaultRegion: "ap-south-1",
      },
    );
    assert.deepStrictEqual(
      makeAwsIdentity("dev", callerIdentity, {
        CDK_DEFAULT_REGION: "us-west-2",
        AWS_REGION: "ap-south-1",
      }),
      {
        profile: "dev",
        account: "123456789012",
        arn: "arn:aws:iam::123456789012:user/operator",
        defaultRegion: "us-west-2",
      },
    );
    assert.strictEqual(
      makeAwsIdentity("dev", callerIdentity, {}).defaultRegion,
      "eu-west-2",
    );
  });
});
