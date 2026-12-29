import { afterEach, describe, expect, it, vi } from "vitest";
import { CONFIG_CONTEXT_KEYS } from "../../lib/config/constants.ts";
import { ENVIRONMENT, envConfig } from "../../lib/config/environment.ts";
import {
  loadConfig as loadConfigWithEnvironment,
  type ConfigEnvironment,
  type ContextReader,
} from "../../lib/config/load-config.ts";
import {
  TEST_BUCKET_NAME,
  TEST_DEPLOYMENT_ID,
  TEST_SECRETS_PARAMETER_NAME,
  TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
  testBucketName,
} from "../helpers.ts";

const TEST_ACCOUNT = "123456789012";

const defaultEnvironment: ConfigEnvironment = {
  CDK_DEFAULT_ACCOUNT: TEST_ACCOUNT,
};

const loadConfig = (
  read: ContextReader,
  environment: ConfigEnvironment = defaultEnvironment,
) => loadConfigWithEnvironment(read, environment);

const rawReader = (values: Record<string, unknown>) => (key: string) =>
  values[key];

const readerWithDeploymentId =
  (values: Record<string, unknown>) => (key: string) =>
    key === "deploymentId" && !("deploymentId" in values)
      ? TEST_DEPLOYMENT_ID
      : values[key];

const loadErrorMessage = (values: Record<string, unknown>): string => {
  try {
    loadConfig(readerWithDeploymentId(values));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected loadConfig to throw");
};

describe("loadConfig", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the resolved defaults when only deploymentId is set", () => {
    const config = loadConfig(rawReader({ deploymentId: TEST_DEPLOYMENT_ID }));
    expect(config).toEqual({
      deploymentId: TEST_DEPLOYMENT_ID,
      hostname: "opencode.example.com",
      instanceName: "opencode-bazook",
      instanceType: "t3.medium",
      subnetId: undefined,
      opencodeVersion: "2.6.4",
      region: "eu-west-2",
      dns: { mode: "manual" },
      tlsMode: "auto",
      recordName: "opencode.example.com",
      bucketName: TEST_BUCKET_NAME,
      secretsParameterName: TEST_SECRETS_PARAMETER_NAME,
      backupRetentionDays: 30,
      exposure: "caddy",
      tailscale: undefined,
    });
  });

  it("requires a lowercase UUID deploymentId with no fallback", () => {
    expect(() => loadConfig(rawReader({}))).toThrow(/Context "deploymentId"/);
    for (const deploymentId of [
      undefined,
      null,
      "",
      42,
      true,
      {},
      "123e4567-e89b-12d3-a456-42661417400",
      "123e4567-e89b-12d3-a456-4266141740000",
      "123E4567-E89B-12D3-A456-426614174000",
      "123e4567e89b12d3a456426614174000",
      "123e4567-e89b-12d3-a456-42661417400g",
      "{123e4567-e89b-12d3-a456-426614174000}",
      " 123e4567-e89b-12d3-a456-426614174000",
    ]) {
      expect(() => loadConfig(rawReader({ deploymentId }))).toThrow(
        /Context "deploymentId"/,
      );
    }
  });

  it("accepts lowercase UUID deploymentIds", () => {
    for (const deploymentId of [
      "123e4567-e89b-12d3-a456-426614174000",
      "00000000-0000-0000-0000-000000000000",
      "abcdef01-2345-6789-abcd-ef0123456789",
    ]) {
      expect(loadConfig(rawReader({ deploymentId })).deploymentId).toBe(
        deploymentId,
      );
    }
  });

  it("resolves the production environment from CDK environment variables", () => {
    vi.stubEnv("CDK_DEFAULT_ACCOUNT", TEST_ACCOUNT);
    vi.stubEnv("CDK_DEFAULT_REGION", undefined);
    expect(envConfig[ENVIRONMENT.PRODUCTION].env).toEqual({
      account: TEST_ACCOUNT,
      region: "eu-west-2",
    });

    vi.stubEnv("CDK_DEFAULT_REGION", "us-east-1");
    expect(envConfig[ENVIRONMENT.PRODUCTION].env).toEqual({
      account: TEST_ACCOUNT,
      region: "us-east-1",
    });
  });

  it("fails clearly when CDK_DEFAULT_ACCOUNT is missing or blank", () => {
    expect(() => loadConfig(readerWithDeploymentId({}), {})).toThrow(
      /CDK_DEFAULT_ACCOUNT/,
    );
    vi.stubEnv("CDK_DEFAULT_ACCOUNT", undefined);
    expect(() => envConfig[ENVIRONMENT.PRODUCTION]).toThrow(
      /CDK_DEFAULT_ACCOUNT/,
    );

    expect(() =>
      loadConfig(readerWithDeploymentId({}), { CDK_DEFAULT_ACCOUNT: "   " }),
    ).toThrow(/CDK_DEFAULT_ACCOUNT/);
  });

  it("derives the default bucket name from the deployment id", () => {
    const deploymentId = "11111111-2222-3333-4444-555555555555";
    const environment = { CDK_DEFAULT_ACCOUNT: "987654321098" };
    expect(
      loadConfig(readerWithDeploymentId({ deploymentId }), environment)
        .bucketName,
    ).toBe(testBucketName(deploymentId));
    expect(
      loadConfig(
        readerWithDeploymentId({ deploymentId, instanceName: "custom-box" }),
        environment,
      ).bucketName,
    ).toBe(testBucketName(deploymentId));
  });

  it("derives the secrets parameter name from the deployment id", () => {
    expect(loadConfig(readerWithDeploymentId({})).secretsParameterName).toBe(
      TEST_SECRETS_PARAMETER_NAME,
    );
    expect(
      loadConfig(readerWithDeploymentId({ instanceName: "custom-box" }))
        .secretsParameterName,
    ).toBe(TEST_SECRETS_PARAMETER_NAME);
  });

  it("applies context overrides", () => {
    const config = loadConfig(
      readerWithDeploymentId({
        hostname: "test.example.com",
        instanceName: "custom-box",
        instanceType: "t3.large",
        subnetId: "subnet-0123456789abcdef0",
        opencodeVersion: "2.7.0",
      }),
    );
    expect(config).toEqual({
      deploymentId: TEST_DEPLOYMENT_ID,
      hostname: "test.example.com",
      instanceName: "custom-box",
      instanceType: "t3.large",
      subnetId: "subnet-0123456789abcdef0",
      opencodeVersion: "2.7.0",
      region: "eu-west-2",
      dns: { mode: "manual" },
      tlsMode: "auto",
      recordName: "test.example.com",
      bucketName: TEST_BUCKET_NAME,
      secretsParameterName: TEST_SECRETS_PARAMETER_NAME,
      backupRetentionDays: 30,
      exposure: "caddy",
      tailscale: undefined,
    });
  });

  it("rejects null and empty explicit values instead of coalescing them", () => {
    for (const [key, value] of [
      ["hostname", ""],
      ["hostname", null],
      ["instanceName", ""],
      ["instanceName", null],
      ["instanceType", ""],
      ["instanceType", null],
      ["subnetId", ""],
      ["subnetId", null],
      ["opencodeVersion", null],
      ["dnsMode", ""],
      ["tlsMode", null],
      ["backupRetentionDays", null],
    ] as const) {
      expect(() =>
        loadConfig(readerWithDeploymentId({ [key]: value })),
      ).toThrow(new RegExp(`Context "${key}"`));
    }
  });

  it("ignores removed legacy Lightsail context keys", () => {
    const read = vi.fn(
      readerWithDeploymentId({
        bundleId: "large_3_0",
        blueprintId: "ubuntu_22_04",
        availabilityZone: "eu-west-2b",
      }),
    );
    const config = loadConfig(read);
    expect(read.mock.calls).toEqual(CONFIG_CONTEXT_KEYS.map((key) => [key]));
    expect(config).not.toHaveProperty("bundleId");
    expect(config).not.toHaveProperty("blueprintId");
    expect(config).not.toHaveProperty("availabilityZone");
  });

  it("accepts numeric and numeric-string backup retention overrides", () => {
    expect(
      loadConfig(readerWithDeploymentId({ backupRetentionDays: 7 }))
        .backupRetentionDays,
    ).toBe(7);
    expect(
      loadConfig(readerWithDeploymentId({ backupRetentionDays: "14" }))
        .backupRetentionDays,
    ).toBe(14);
    expect(
      loadConfig(readerWithDeploymentId({ backupRetentionDays: "1" }))
        .backupRetentionDays,
    ).toBe(1);
    expect(
      loadConfig(readerWithDeploymentId({ backupRetentionDays: 3650 }))
        .backupRetentionDays,
    ).toBe(3650);
  });

  it("rejects invalid backup retention values", () => {
    for (const backupRetentionDays of [
      0,
      -1,
      1.5,
      "0",
      "-3",
      "1.5",
      "abc",
      "30days",
      " 30",
      "",
      3651,
      "3651",
      true,
      {},
    ]) {
      expect(() =>
        loadConfig(readerWithDeploymentId({ backupRetentionDays })),
      ).toThrow(/Context "backupRetentionDays"/);
    }
  });

  it("accepts Route 53 DNS mode with a hosted zone and record name", () => {
    const config = loadConfig(
      readerWithDeploymentId({
        hostname: "opencode.example.com",
        dnsMode: "route53",
        hostedZoneId: "Z1234567890ABC",
        recordName: "box.example.com",
      }),
    );
    expect(config.dns).toEqual({
      mode: "route53",
      hostedZoneId: "Z1234567890ABC",
    });
    expect(config.recordName).toBe("box.example.com");
  });

  it("defaults the record name to the configured hostname", () => {
    const config = loadConfig(
      readerWithDeploymentId({ hostname: "box.example.com" }),
    );
    expect(config.recordName).toBe("box.example.com");
    expect(
      loadConfig(
        readerWithDeploymentId({
          hostname: "box.example.com",
          recordName: "app.example.com",
        }),
      ).recordName,
    ).toBe("app.example.com");
  });

  it("rejects unknown DNS modes", () => {
    for (const dnsMode of ["cloudflare", "Route53", "automatic", "MANUAL"]) {
      expect(() => loadConfig(readerWithDeploymentId({ dnsMode }))).toThrow(
        /Context "dnsMode"/,
      );
    }
    expect(() => loadConfig(readerWithDeploymentId({ dnsMode: 42 }))).toThrow(
      /dnsMode/,
    );
  });

  it("accepts auto and http TLS modes", () => {
    expect(loadConfig(readerWithDeploymentId({})).tlsMode).toBe("auto");
    expect(
      loadConfig(readerWithDeploymentId({ tlsMode: "auto" })).tlsMode,
    ).toBe("auto");
    expect(
      loadConfig(readerWithDeploymentId({ tlsMode: "http" })).tlsMode,
    ).toBe("http");
  });

  it("rejects unknown TLS modes", () => {
    for (const tlsMode of ["https", "AUTO", "HTTP", "letsencrypt", "none"]) {
      expect(() => loadConfig(readerWithDeploymentId({ tlsMode }))).toThrow(
        /Context "tlsMode"/,
      );
    }
    expect(() => loadConfig(readerWithDeploymentId({ tlsMode: 42 }))).toThrow(
      /tlsMode/,
    );
    expect(() => loadConfig(readerWithDeploymentId({ tlsMode: true }))).toThrow(
      /tlsMode/,
    );
  });

  it("requires a hosted zone id in Route 53 mode", () => {
    expect(() =>
      loadConfig(readerWithDeploymentId({ dnsMode: "route53" })),
    ).toThrow(/Context "hostedZoneId" is required when dnsMode is "route53"/);
  });

  it("rejects malformed hosted zone ids in both DNS modes", () => {
    for (const hostedZoneId of [
      "Z",
      "1234567890ABC",
      "z1234567890abc",
      "Z123/abc",
      "/hostedzone/Z123",
      "Z123 abc",
      "",
    ]) {
      expect(() =>
        loadConfig(
          readerWithDeploymentId({ dnsMode: "route53", hostedZoneId }),
        ),
      ).toThrow(/Context "hostedZoneId"/);
      expect(() =>
        loadConfig(readerWithDeploymentId({ dnsMode: "manual", hostedZoneId })),
      ).toThrow(/Context "hostedZoneId"/);
    }
    expect(() =>
      loadConfig(readerWithDeploymentId({ hostedZoneId: 123 })),
    ).toThrow(/hostedZoneId/);
  });

  it("rejects malformed record names", () => {
    for (const recordName of [
      "https://app.example.com",
      "app",
      "app.example.com.",
      "App.Example.com",
      "app_example.com",
      "app.example.com/path",
      "",
    ]) {
      expect(() => loadConfig(readerWithDeploymentId({ recordName }))).toThrow(
        /Context "recordName"/,
      );
    }
    expect(() =>
      loadConfig(readerWithDeploymentId({ recordName: 42 })),
    ).toThrow(/recordName/);
    expect(() =>
      loadConfig(readerWithDeploymentId({ recordName: null })),
    ).toThrow(/Context "recordName"/);
  });

  it("accepts optional DNS settings in manual mode but validates them", () => {
    const config = loadConfig(
      readerWithDeploymentId({
        dnsMode: "manual",
        hostedZoneId: "Z1234567890ABC",
        recordName: "box.example.com",
      }),
    );
    expect(config.dns).toEqual({ mode: "manual" });
    expect(config.recordName).toBe("box.example.com");
  });

  it("rejects a hostname with a scheme", () => {
    expect(() =>
      loadConfig(
        readerWithDeploymentId({ hostname: "https://opencode.example.com" }),
      ),
    ).toThrow(/Context "hostname"/);
  });

  it("rejects an invalid instance name", () => {
    expect(() =>
      loadConfig(readerWithDeploymentId({ instanceName: "Not_Valid" })),
    ).toThrow(/Context "instanceName"/);
  });

  it("rejects a non-string context value", () => {
    expect(() =>
      loadConfig(readerWithDeploymentId({ instanceName: 42 })),
    ).toThrow(/Context "instanceName"/);
    expect(() => loadConfig(readerWithDeploymentId({ hostname: 42 }))).toThrow(
      /Context "hostname"/,
    );
  });

  it("accepts prerelease OpenCode version overrides", () => {
    expect(
      loadConfig(readerWithDeploymentId({ opencodeVersion: "2.7.0-beta.1" }))
        .opencodeVersion,
    ).toBe("2.7.0-beta.1");
  });

  it("rejects non-semantic OpenCode versions", () => {
    for (const opencodeVersion of [
      "latest",
      "2.6",
      "v2.6.4",
      "2.6.4 beta",
      "../2.6.4",
      "2.6.4;rm",
      "",
    ]) {
      expect(() =>
        loadConfig(readerWithDeploymentId({ opencodeVersion })),
      ).toThrow(/Context "opencodeVersion"/);
    }
  });

  it("rejects a non-string OpenCode version override", () => {
    expect(() =>
      loadConfig(readerWithDeploymentId({ opencodeVersion: 264 })),
    ).toThrow(/Context "opencodeVersion"/);
  });

  it("resolves the deployment region and deployment-scoped default bucket name", () => {
    expect(loadConfig(readerWithDeploymentId({})).region).toBe("eu-west-2");
    expect(
      loadConfig(readerWithDeploymentId({ instanceName: "custom-box" }))
        .bucketName,
    ).toBe(TEST_BUCKET_NAME);
  });

  it("uses CDK_DEFAULT_REGION and falls back to eu-west-2 when unset or empty", () => {
    expect(
      loadConfig(readerWithDeploymentId({}), {
        CDK_DEFAULT_ACCOUNT: TEST_ACCOUNT,
        CDK_DEFAULT_REGION: "us-east-1",
      }).region,
    ).toBe("us-east-1");
    expect(
      loadConfig(readerWithDeploymentId({}), {
        CDK_DEFAULT_ACCOUNT: TEST_ACCOUNT,
        CDK_DEFAULT_REGION: "   ",
      }).region,
    ).toBe("eu-west-2");
  });

  it("accepts a valid bucket name override", () => {
    const config = loadConfig(
      readerWithDeploymentId({ bucketName: "my-opencode-bucket-01" }),
    );
    expect(config.bucketName).toBe("my-opencode-bucket-01");
  });

  it("rejects invalid bucket name overrides", () => {
    for (const bucketName of [
      "ab",
      "Uppercase-Bucket",
      "has_underscore",
      "-leading",
      "trailing-",
      "a".repeat(64),
      "",
    ]) {
      expect(() => loadConfig(readerWithDeploymentId({ bucketName }))).toThrow(
        /Context "bucketName"/,
      );
    }
  });

  it("rejects a non-string bucket name override", () => {
    expect(() =>
      loadConfig(readerWithDeploymentId({ bucketName: 42 })),
    ).toThrow(/Context "bucketName"/);
    expect(() =>
      loadConfig(readerWithDeploymentId({ bucketName: null })),
    ).toThrow(/Context "bucketName"/);
  });

  it("keeps the derived bucket and secrets names independent of a long instance name", () => {
    const instanceName = "a".repeat(60);
    expect(
      loadConfig(readerWithDeploymentId({ instanceName })).bucketName,
    ).toBe(TEST_BUCKET_NAME);
    expect(
      loadConfig(readerWithDeploymentId({ instanceName })).secretsParameterName,
    ).toBe(TEST_SECRETS_PARAMETER_NAME);
    expect(
      loadConfig(
        readerWithDeploymentId({
          instanceName,
          bucketName: "custom-bucket-123",
        }),
      ).bucketName,
    ).toBe("custom-bucket-123");
  });

  it("declares exactly the config context keys without Lightsail fields", () => {
    expect(CONFIG_CONTEXT_KEYS).toEqual([
      "deploymentId",
      "hostname",
      "instanceName",
      "instanceType",
      "opencodeVersion",
      "dnsMode",
      "hostedZoneId",
      "tlsMode",
      "recordName",
      "bucketName",
      "backupRetentionDays",
      "exposure",
      "tailscaleHostname",
      "tailscaleAccess",
      "tailscaleHttpsPort",
      "tailscaleAuthKeyParameterName",
      "subnetId",
    ]);
  });

  it("defaults instanceType to t3.medium and accepts supported instance types", () => {
    expect(loadConfig(readerWithDeploymentId({})).instanceType).toBe(
      "t3.medium",
    );
    for (const instanceType of [
      "t3.medium",
      "t3.large",
      "t3a.nano",
      "m7i-flex.large",
      "u-6tb1.56xlarge",
      "mac2.metal",
    ]) {
      expect(
        loadConfig(readerWithDeploymentId({ instanceType })).instanceType,
      ).toBe(instanceType);
    }
  });

  it("rejects invalid instance types", () => {
    for (const instanceType of [
      "",
      "medium",
      "t3",
      "T3.MEDIUM",
      "t3.",
      ".medium",
      "t3.medium;rm -rf /",
      "t3 medium",
      "9t3.medium",
      null,
      42,
      true,
      {},
    ]) {
      expect(() =>
        loadConfig(readerWithDeploymentId({ instanceType })),
      ).toThrow(/Context "instanceType"/);
    }
  });

  it("accepts optional valid subnet IDs and leaves them unset by default", () => {
    expect(loadConfig(readerWithDeploymentId({})).subnetId).toBeUndefined();
    for (const subnetId of [
      "subnet-0123456789abcdef0",
      "subnet-12345678",
      "subnet-abcdef12",
    ]) {
      expect(loadConfig(readerWithDeploymentId({ subnetId })).subnetId).toBe(
        subnetId,
      );
    }
  });

  it("rejects invalid subnet IDs", () => {
    for (const subnetId of [
      "",
      "subnet-",
      "subnet-1234",
      "subnet-0123456789abcdefg",
      "subnet-0123456789abcdef01",
      "vpc-0123456789abcdef0",
      "subnet_0123456789abcdef0",
      "subnet-ABCDEF12",
      " subnet-12345678",
      "subnet-12345678 ",
      null,
      42,
      true,
      {},
    ]) {
      expect(() => loadConfig(readerWithDeploymentId({ subnetId }))).toThrow(
        /Context "subnetId"/,
      );
    }
  });

  it("reads only CONFIG_CONTEXT_KEYS and ignores unknown auth-key context", () => {
    const read = vi.fn(
      readerWithDeploymentId({
        tailscaleAuthKey: "tskey-auth-SENTINEL",
      }),
    );
    const config = loadConfig(read);

    expect(read.mock.calls).toEqual(CONFIG_CONTEXT_KEYS.map((key) => [key]));
    expect(read).toHaveBeenCalledTimes(CONFIG_CONTEXT_KEYS.length);
    expect("tailscaleAuthKey" in config).toBe(false);
    expect(JSON.stringify(config)).not.toContain("SENTINEL");
    expect(JSON.stringify(config)).not.toContain("tailscaleAuthKey");
  });

  it("resolves Tailscale exposure with Serve and the default HTTPS port", () => {
    const config = loadConfig(
      readerWithDeploymentId({
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
      }),
    );
    expect(config.exposure).toBe("tailscale");
    expect(config.tailscale).toEqual({
      hostname: "box.tail1234.ts.net",
      access: "serve",
      httpsPort: 443,
      authKeyParameterName: TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
    });
  });

  it("resolves Tailscale Funnel on an explicit HTTPS port", () => {
    const config = loadConfig(
      readerWithDeploymentId({
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        tailscaleAccess: "funnel",
        tailscaleHttpsPort: 8443,
      }),
    );
    expect(config.tailscale).toEqual({
      hostname: "box.tail1234.ts.net",
      access: "funnel",
      httpsPort: 8443,
      authKeyParameterName: TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
    });
  });

  it("accepts integer and all-digit string Tailscale HTTPS ports", () => {
    for (const port of [443, 8443, 10000] as const) {
      for (const tailscaleHttpsPort of [port, String(port)]) {
        expect(
          loadConfig(
            readerWithDeploymentId({
              exposure: "tailscale",
              tailscaleHostname: "box.tail1234.ts.net",
              tailscaleHttpsPort,
            }),
          ).tailscale?.httpsPort,
        ).toBe(port);
      }
    }
  });

  it("derives the Tailscale auth key parameter name from the deployment id", () => {
    const config = loadConfig(
      readerWithDeploymentId({
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        instanceName: "custom-box",
      }),
    );
    expect(config.tailscale?.authKeyParameterName).toBe(
      TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
    );
    expect(config.tailscale).not.toHaveProperty("authKeyObject");
    expect(config.tailscale).not.toHaveProperty("setupScriptObject");
  });

  it("accepts a valid Tailscale auth key parameter name override", () => {
    for (const tailscaleAuthKeyParameterName of [
      "/custom/tailscale/auth-key",
      "custom/tailscale/auth-key",
      "/team.opencode_key-1/auth",
    ]) {
      const config = loadConfig(
        readerWithDeploymentId({
          exposure: "tailscale",
          tailscaleHostname: "box.tail1234.ts.net",
          instanceName: "custom-box",
          tailscaleAuthKeyParameterName,
        }),
      );
      expect(config.tailscale?.authKeyParameterName).toBe(
        tailscaleAuthKeyParameterName,
      );
    }
  });

  it("requires tailscaleHostname under Tailscale exposure", () => {
    expect(loadErrorMessage({ exposure: "tailscale" })).toBe(
      'Context "tailscaleHostname" is required when exposure is "tailscale"',
    );
  });

  it("rejects Route 53 DNS under Tailscale exposure", () => {
    expect(
      loadErrorMessage({
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        dnsMode: "route53",
        hostedZoneId: "Z1234567890ABC",
      }),
    ).toBe(
      'Context "dnsMode" must be "manual" when exposure is "tailscale"; tailnet exposure creates no Route 53 record',
    );
  });

  it("rejects http TLS mode under Tailscale exposure", () => {
    expect(
      loadErrorMessage({
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        tlsMode: "http",
      }),
    ).toBe(
      'Context "tlsMode": "http" is only supported when exposure is "caddy"',
    );
  });

  it("reports multiple Tailscale cross-field errors together in order", () => {
    expect(
      loadErrorMessage({
        exposure: "tailscale",
        dnsMode: "route53",
        hostedZoneId: "Z1234567890ABC",
        tlsMode: "http",
      }),
    ).toBe(
      [
        'Context "tailscaleHostname" is required when exposure is "tailscale"',
        'Context "dnsMode" must be "manual" when exposure is "tailscale"; tailnet exposure creates no Route 53 record',
        'Context "tlsMode": "http" is only supported when exposure is "caddy"',
      ].join("\n"),
    );
  });

  it("accepts a valid Tailscale auth key parameter name override under Caddy exposure", () => {
    for (const tailscaleAuthKeyParameterName of [
      "/custom/tailscale/auth-key",
      "custom/tailscale/auth-key",
      "/team.opencode_key-1/auth",
    ]) {
      const config = loadConfig(
        readerWithDeploymentId({
          exposure: "caddy",
          tailscaleAuthKeyParameterName,
        }),
      );
      expect(config.tailscale).toBeUndefined();
    }
  });

  it("rejects invalid Tailscale auth key parameter name overrides", () => {
    for (const tailscaleAuthKeyParameterName of [
      null,
      "",
      " ",
      "/",
      "//",
      "/a//b",
      "/a/",
      "/a/./b",
      "/a/../b",
      "..",
      "has space",
      "https://ssm/key",
      "arn:aws:ssm:eu-west-2:123456789012:parameter/key",
      "key?version=1",
      "key:value",
      "a".repeat(1012),
      42,
      true,
      {},
    ]) {
      expect(() =>
        loadConfig(readerWithDeploymentId({ tailscaleAuthKeyParameterName })),
      ).toThrow(/Context "tailscaleAuthKeyParameterName"/);
    }
  });

  it("rejects invalid exposure values", () => {
    for (const exposure of [
      "Caddy",
      "TAILSCALE",
      "nginx",
      "",
      null,
      42,
      true,
      [],
    ]) {
      expect(() => loadConfig(readerWithDeploymentId({ exposure }))).toThrow(
        /Context "exposure"/,
      );
    }
  });

  it("rejects invalid Tailscale hostnames", () => {
    for (const tailscaleHostname of [
      null,
      "",
      42,
      true,
      [],
      "https://box.tail1234.ts.net",
      "box.tail1234.ts.net.",
      "box.tail1234.ts.net:443",
      "box.tail1234.ts.net/path",
      "BOX.tail1234.ts.net",
      "box.TAIL1234.ts.net",
      "box",
      "box.tail1234.ts.net.evil",
      "box.tail1234.example.com",
      "a.b.tail1234.ts.net",
      "box_tail.tail1234.ts.net",
    ]) {
      expect(() =>
        loadConfig(readerWithDeploymentId({ tailscaleHostname })),
      ).toThrow(/Context "tailscaleHostname"/);
    }
  });

  it("rejects invalid Tailscale access values", () => {
    for (const tailscaleAccess of [
      "Serve",
      "FUNNEL",
      "public",
      "caddy",
      "",
      null,
      42,
      true,
      [],
    ]) {
      expect(() =>
        loadConfig(readerWithDeploymentId({ tailscaleAccess })),
      ).toThrow(/Context "tailscaleAccess"/);
    }
  });

  it("rejects invalid Tailscale HTTPS ports with a helpful message", () => {
    for (const tailscaleHttpsPort of [
      null,
      "",
      0,
      80,
      8443.5,
      "8443x",
      true,
      [],
      {},
      10001,
      -1,
      "10001",
      "443.5",
      " 443",
      "443 ",
    ]) {
      expect(() =>
        loadConfig(readerWithDeploymentId({ tailscaleHttpsPort })),
      ).toThrow(/Context "tailscaleHttpsPort"/);
    }
    expect(loadErrorMessage({ tailscaleHttpsPort: null })).toBe(
      'Context "tailscaleHttpsPort" must be 443, 8443, or 10000, got null',
    );
    expect(loadErrorMessage({ tailscaleHttpsPort: "8443x" })).toBe(
      'Context "tailscaleHttpsPort" must be 443, 8443, or 10000, got "8443x"',
    );
  });

  it("rejects funnel access under Caddy exposure", () => {
    const message =
      'Context "tailscaleAccess" must be "serve" when exposure is "caddy"';
    expect(loadErrorMessage({ tailscaleAccess: "funnel" })).toBe(message);
    expect(
      loadErrorMessage({ exposure: "caddy", tailscaleAccess: "funnel" }),
    ).toBe(message);
  });

  it("accepts and ignores valid Tailscale fields under Caddy exposure", () => {
    const config = loadConfig(
      readerWithDeploymentId({
        exposure: "caddy",
        tailscaleHostname: "box.tail1234.ts.net",
        tailscaleAccess: "serve",
        tailscaleHttpsPort: 8443,
        tailscaleAuthKeyParameterName: "/custom/tailscale/auth-key",
      }),
    );
    expect(config.exposure).toBe("caddy");
    expect(config.tailscale).toBeUndefined();
    expect(config.hostname).toBe("opencode.example.com");
    expect(config.recordName).toBe("opencode.example.com");
    expect(JSON.stringify(config)).not.toContain("tail1234");
  });

  it("still rejects malformed Tailscale fields under Caddy exposure", () => {
    expect(() =>
      loadConfig(
        readerWithDeploymentId({
          tailscaleHostname: "https://box.tail1234.ts.net",
        }),
      ),
    ).toThrow(/Context "tailscaleHostname"/);
    expect(() =>
      loadConfig(
        readerWithDeploymentId({ exposure: "caddy", tailscaleHttpsPort: 80 }),
      ),
    ).toThrow(/Context "tailscaleHttpsPort"/);
    expect(() =>
      loadConfig(
        readerWithDeploymentId({
          exposure: "caddy",
          tailscaleAccess: "public",
        }),
      ),
    ).toThrow(/Context "tailscaleAccess"/);
  });

  it("resolves Tailscale without legacy bucket object keys and ignores unknown auth-key context", () => {
    const read = vi.fn(
      readerWithDeploymentId({
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        tailscaleAuthKey: "tskey-auth-SENTINEL",
      }),
    );
    const config = loadConfig(read);
    expect(config.tailscale).toEqual({
      hostname: "box.tail1234.ts.net",
      access: "serve",
      httpsPort: 443,
      authKeyParameterName: TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
    });
    expect(JSON.stringify(config)).not.toContain("SENTINEL");
    expect(JSON.stringify(config)).not.toContain("authKeyObject");
    expect(JSON.stringify(config)).not.toContain("setupScriptObject");
    expect(read.mock.calls).toEqual(CONFIG_CONTEXT_KEYS.map((key) => [key]));
  });

  it("rejects malformed hostname and recordName context values", () => {
    for (const base of [{}, { exposure: "caddy" }]) {
      expect(() =>
        loadConfig(
          readerWithDeploymentId({
            ...base,
            hostname: "https://bad.example.com",
          }),
        ),
      ).toThrow(/Context "hostname"/);
      expect(() =>
        loadConfig(
          readerWithDeploymentId({
            ...base,
            recordName: "bad_record.example.com",
          }),
        ),
      ).toThrow(/Context "recordName"/);
    }
  });
});
