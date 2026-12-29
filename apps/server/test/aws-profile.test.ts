import { assert, describe, it } from "@effect/vitest";
import {
  hasAwsProfile,
  isSsoProfile,
  parseAwsIni,
  resolveAwsConfigPaths,
  resolveDefaultRegion,
} from "../src/aws/profile.ts";

const files = (config: string, credentials = "") => ({
  config,
  credentials,
});

describe("AWS profile config detection", () => {
  it("parses INI sections, comments, and key/value pairs", () => {
    const parsed = parseAwsIni(
      [
        "# comment",
        "[default]",
        "region = eu-west-2",
        "[profile dev]",
        "sso_session = corp",
        "; another comment",
        "[sso-session corp]",
        "sso_start_url = https://example.awsapps.com/start",
      ].join("\n"),
    );
    assert.deepStrictEqual(parsed.profile, undefined);
    assert.strictEqual(parsed["default"]?.region, "eu-west-2");
    assert.strictEqual(parsed["profile dev"]?.sso_session, "corp");
    assert.strictEqual(
      parsed["sso-session corp"]?.sso_start_url,
      "https://example.awsapps.com/start",
    );
  });

  it("detects profiles in config and credentials files", () => {
    const config = files(
      [
        "[default]",
        "region = eu-west-2",
        "[profile dev]",
        "region = us-east-1",
      ].join("\n"),
      ["[ci]", "aws_access_key_id = example"].join("\n"),
    );
    assert.strictEqual(hasAwsProfile("default", config), true);
    assert.strictEqual(hasAwsProfile("dev", config), true);
    assert.strictEqual(hasAwsProfile("ci", config), true);
    assert.strictEqual(hasAwsProfile("missing", config), false);
    assert.strictEqual(hasAwsProfile("dev", files("")), false);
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

  it("detects IAM Identity Center profiles from profile or session config", () => {
    assert.strictEqual(
      isSsoProfile(
        "dev",
        files(
          [
            "[profile dev]",
            "sso_start_url = https://example.awsapps.com/start",
          ].join("\n"),
        ),
      ),
      true,
    );
    assert.strictEqual(
      isSsoProfile(
        "dev",
        files(
          [
            "[profile dev]",
            "sso_session = corp",
            "[sso-session corp]",
            "sso_region = eu-west-2",
          ].join("\n"),
        ),
      ),
      true,
    );
    assert.strictEqual(
      isSsoProfile(
        "dev",
        files("", ["[dev]", "sso_role_name = AdministratorAccess"].join("\n")),
      ),
      true,
    );
    assert.strictEqual(
      isSsoProfile(
        "dev",
        files(["[profile dev]", "region = eu-west-2"].join("\n")),
      ),
      false,
    );
    assert.strictEqual(
      isSsoProfile(
        undefined,
        files(["[default]", "sso_account_id = 123456789012"].join("\n")),
      ),
      true,
    );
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
});
