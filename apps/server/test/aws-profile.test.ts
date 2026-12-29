import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hasAwsProfile,
  isSsoProfile,
  loadAwsProfiles,
  normalizeAwsProfile,
  resolveAwsConfigPaths,
  resolveDefaultRegion,
  resolveEffectiveAwsProfile,
  type AwsProfiles,
} from "../src/aws/profile.ts";

const withTempAwsFiles = <A, E>(
  options: {
    readonly config?: string;
    readonly credentials?: string;
  },
  run: (env: NodeJS.ProcessEnv) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const dir = await mkdtemp(join(tmpdir(), "aws-profile-"));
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

describe("AWS profile config detection", () => {
  it("detects profiles in parsed config and credentials maps", () => {
    const profiles: AwsProfiles = {
      default: { region: "eu-west-2" },
      dev: { region: "us-east-1" },
      ci: { aws_access_key_id: "example" },
    };
    assert.strictEqual(hasAwsProfile("default", profiles), true);
    assert.strictEqual(hasAwsProfile("dev", profiles), true);
    assert.strictEqual(hasAwsProfile("ci", profiles), true);
    assert.strictEqual(hasAwsProfile("missing", profiles), false);
    assert.strictEqual(hasAwsProfile("dev", {}), false);
  });

  it("ignores inherited prototype properties when checking profiles", () => {
    assert.strictEqual(hasAwsProfile("__proto__", {}), false);
    assert.strictEqual(hasAwsProfile("toString", {}), false);
    assert.strictEqual(isSsoProfile("__proto__", {}), false);
    assert.strictEqual(isSsoProfile("toString", {}), false);
    assert.strictEqual(isSsoProfile(undefined, {}), false);
  });

  it("normalizes AWS profile input", () => {
    assert.strictEqual(normalizeAwsProfile(" work "), "work");
    assert.strictEqual(normalizeAwsProfile(""), undefined);
    assert.strictEqual(normalizeAwsProfile("default"), "default");
    assert.strictEqual(normalizeAwsProfile("DEFAULT"), "DEFAULT");
    assert.strictEqual(normalizeAwsProfile(undefined), undefined);
  });

  it("reads AWS config and credentials paths from environment overrides", () => {
    const resolved = resolveAwsConfigPaths({
      HOME: "/home/operator",
      AWS_CONFIG_FILE: "/custom/config",
      AWS_SHARED_CREDENTIALS_FILE: "/custom/credentials",
    });
    assert.deepStrictEqual(resolved, {
      config: "/custom/config",
      credentials: "/custom/credentials",
    });

    const defaulted = resolveAwsConfigPaths({ HOME: "/home/operator" });
    assert.deepStrictEqual(defaulted, {
      config: "/home/operator/.aws/config",
      credentials: "/home/operator/.aws/credentials",
    });
  });

  it("detects IAM Identity Center profiles across SDK SSO keys", () => {
    assert.strictEqual(
      isSsoProfile("dev", {
        dev: { sso_start_url: "https://example.awsapps.com/start" },
      }),
      true,
    );
    assert.strictEqual(
      isSsoProfile("dev", {
        dev: { sso_session: "corp" },
        "sso-session.corp": { sso_region: "eu-west-2" },
      }),
      true,
    );
    assert.strictEqual(
      isSsoProfile("dev", {
        dev: { sso_region: "eu-west-2" },
      }),
      true,
    );
    assert.strictEqual(
      isSsoProfile("dev", {
        dev: { sso_account_id: "123456789012" },
      }),
      true,
    );
    assert.strictEqual(
      isSsoProfile("dev", {
        dev: { sso_role_name: "AdministratorAccess" },
      }),
      true,
    );
    assert.strictEqual(
      isSsoProfile("dev", {
        dev: { region: "eu-west-2" },
      }),
      false,
    );
    assert.strictEqual(
      isSsoProfile(undefined, {
        default: { sso_account_id: "123456789012" },
      }),
      true,
    );
    assert.strictEqual(isSsoProfile("missing", {}), false);
  });

  it("resolves the effective profile from explicit profile, AWS_PROFILE, AWS_DEFAULT_PROFILE, then default", () => {
    assert.strictEqual(
      resolveEffectiveAwsProfile("dev", {
        AWS_PROFILE: "corp",
        AWS_DEFAULT_PROFILE: "fallback",
      }),
      "dev",
    );
    assert.strictEqual(
      resolveEffectiveAwsProfile(undefined, {
        AWS_PROFILE: "corp",
        AWS_DEFAULT_PROFILE: "fallback",
      }),
      "corp",
    );
    assert.strictEqual(
      resolveEffectiveAwsProfile(undefined, {
        AWS_DEFAULT_PROFILE: "fallback",
      }),
      "fallback",
    );
    assert.strictEqual(resolveEffectiveAwsProfile(undefined, {}), "default");
  });

  it("resolves the default region from CDK_DEFAULT_REGION, AWS_REGION, then eu-west-2", () => {
    assert.strictEqual(
      resolveDefaultRegion({
        CDK_DEFAULT_REGION: "us-east-1",
        AWS_REGION: "ap-southeast-2",
      }),
      "us-east-1",
    );
    assert.strictEqual(
      resolveDefaultRegion({ AWS_REGION: "ap-southeast-2" }),
      "ap-southeast-2",
    );
    assert.strictEqual(resolveDefaultRegion({}), "eu-west-2");
    assert.strictEqual(
      resolveDefaultRegion({ CDK_DEFAULT_REGION: "", AWS_REGION: "" }),
      "eu-west-2",
    );
  });

  it.live(
    "loads and normalizes AWS config and credentials from environment paths",
    () =>
      withTempAwsFiles(
        {
          config: [
            "# comment",
            "[default]",
            "region = eu-west-2 # inline comment",
            "[profile dev]",
            "sso_session = corp",
            "; another comment",
            "[sso-session corp]",
            "sso_start_url = https://example.awsapps.com/start",
          ].join("\n"),
          credentials: ["[ci]", "aws_access_key_id = example"].join("\n"),
        },
        (env) =>
          Effect.gen(function* () {
            const loaded = yield* Effect.promise(() => loadAwsProfiles(env));
            assert.strictEqual(hasAwsProfile("default", loaded), true);
            assert.strictEqual(hasAwsProfile("dev", loaded), true);
            assert.strictEqual(hasAwsProfile("ci", loaded), true);
            assert.strictEqual(hasAwsProfile("missing", loaded), false);
            assert.strictEqual(loaded.default?.region, "eu-west-2");
            assert.strictEqual(loaded.dev?.sso_session, "corp");
            assert.strictEqual(
              loaded["sso-session.corp"]?.sso_start_url,
              "https://example.awsapps.com/start",
            );
            assert.strictEqual(isSsoProfile("dev", loaded), true);
            assert.strictEqual(isSsoProfile("default", loaded), false);
          }),
      ),
  );

  it.live("returns no profiles when the AWS config files are missing", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() =>
        mkdtemp(join(tmpdir(), "aws-profile-missing-")),
      );
      try {
        const loaded = yield* Effect.promise(() =>
          loadAwsProfiles({
            AWS_CONFIG_FILE: join(dir, "missing-config"),
            AWS_SHARED_CREDENTIALS_FILE: join(dir, "missing-credentials"),
            HOME: dir,
          }),
        );
        assert.deepStrictEqual(loaded, {});
      } finally {
        yield* Effect.promise(() => rm(dir, { recursive: true, force: true }));
      }
    }),
  );

  it.live(
    "rejects blocked __proto__ profile sections without prototype pollution",
    () =>
      withTempAwsFiles(
        {
          config: [
            "[__proto__]",
            "polluted = yes",
            "[profile dev]",
            "region = eu-west-2",
          ].join("\n"),
        },
        (env) =>
          Effect.gen(function* () {
            try {
              const loaded = yield* Effect.promise(() => loadAwsProfiles(env));
              assert.strictEqual(
                Object.hasOwn(Object.prototype, "polluted"),
                false,
              );
              assert.strictEqual(hasAwsProfile("__proto__", loaded), false);
              assert.strictEqual(hasAwsProfile("dev", loaded), false);
            } finally {
              Reflect.deleteProperty(Object.prototype, "polluted");
            }
          }),
      ),
  );
});
