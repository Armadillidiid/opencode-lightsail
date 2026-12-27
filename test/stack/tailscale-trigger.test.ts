import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../lib/config/load-config.ts";
import {
  buildTailscaleSetupUploadConfig,
  writeTailscaleSetupUploadPackage,
  type TailscaleSetupUploadConfig,
} from "../../lib/stack/tailscale-trigger.ts";
import { readAsset } from "../../lib/user-data/assets.ts";
import { renderTailscaleSetupScript } from "../../lib/user-data/render.ts";

const TEST_ACCOUNT = "123456789012";
const AUTH_KEY_SENTINEL = "tskey-auth-SENTINEL-DO-NOT-LEAK";
const tempDirs: string[] = [];

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-tailscale-trigger-"));
  tempDirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const tailscaleConfig = (
  overrides: Record<string, unknown> = {},
): ReturnType<typeof loadConfig> => {
  const context: Record<string, unknown> = {
    exposure: "tailscale",
    tailscaleHostname: "box.tail1234.ts.net",
    ...overrides,
  };
  return loadConfig((key) => context[key]);
};

const fakeS3Module = `"use strict";
const fs = require("node:fs");
class PutObjectCommand {
  constructor(input) {
    this.input = input;
  }
}
class S3Client {
  constructor(config) {
    this.config = config;
  }
  async send(command) {
    const body = command.input.Body;
    const record = {
      config: this.config,
      input: {
        ...command.input,
        Body: Buffer.isBuffer(body) ? body.toString("utf8") : String(body),
      },
    };
    let records = [];
    if (fs.existsSync(process.env.FAKE_S3_OUT)) {
      records = JSON.parse(fs.readFileSync(process.env.FAKE_S3_OUT, "utf8"));
    }
    records.push(record);
    fs.writeFileSync(process.env.FAKE_S3_OUT, JSON.stringify(records));
    const failOn = process.env.FAKE_S3_FAIL_ON;
    const key = command.input.Key || "";
    if (failOn === "auth" && key.endsWith("/auth-key")) {
      throw new Error("simulated auth key upload failure");
    }
    if (failOn === "setup" && key.endsWith("/tailscale-setup.sh")) {
      throw new Error("simulated setup upload failure");
    }
    if (failOn === "all") {
      throw new Error("simulated upload failure");
    }
    return { ETag: '"fake-etag"' };
  }
}
module.exports = { S3Client, PutObjectCommand };
`;

const fakeSsmModule = `"use strict";
const fs = require("node:fs");
class GetParameterCommand {
  constructor(input) {
    this.input = input;
  }
}
class SSMClient {
  constructor(config) {
    this.config = config;
  }
  async send(command) {
    fs.writeFileSync(
      process.env.FAKE_SSM_OUT,
      JSON.stringify({ config: this.config, input: command.input }),
    );
    const mode = process.env.FAKE_SSM_MODE || "ok";
    if (mode === "not-found") {
      const error = new Error("Parameter not found");
      error.name = "ParameterNotFound";
      throw error;
    }
    if (mode === "access-denied") {
      const error = new Error("Access denied");
      error.name = "AccessDeniedException";
      throw error;
    }
    if (mode === "kms-denied") {
      const error = new Error("KMS access denied");
      error.name = "KMSAccessDeniedException";
      throw error;
    }
    if (mode === "kms-not-found") {
      const error = new Error("KMS key not found");
      error.name = "KMSNotFoundException";
      throw error;
    }
    if (mode === "other-error") {
      const error = new Error("Internal failure");
      error.name = "InternalServerError";
      throw error;
    }
    if (mode === "missing-parameter") {
      return {};
    }
    if (mode === "empty-value") {
      return { Parameter: { Type: "SecureString", Value: "" } };
    }
    if (mode === "blank-value") {
      return { Parameter: { Type: "SecureString", Value: "  \\n\\t " } };
    }
    if (mode === "plain-string") {
      return {
        Parameter: { Type: "String", Value: process.env.FAKE_SSM_VALUE },
      };
    }
    return {
      Parameter: {
        Type: "SecureString",
        Value: process.env.FAKE_SSM_VALUE,
      },
    };
  }
}
module.exports = { SSMClient, GetParameterCommand };
`;

const runHandler = (
  uploadConfig: TailscaleSetupUploadConfig,
  options: {
    s3FailOn?: "auth" | "setup" | "all";
    ssmMode?: string;
    ssmValue?: string;
  } = {},
) => {
  const dir = tempDir();
  const runtimeModules = join(tempDir(), "node_modules");
  for (const [name, source] of [
    [join("@aws-sdk", "client-s3"), fakeS3Module],
    [join("@aws-sdk", "client-ssm"), fakeSsmModule],
  ] as const) {
    const sdkDir = join(runtimeModules, name);
    mkdirSync(sdkDir, { recursive: true });
    writeFileSync(join(sdkDir, "index.js"), source);
    writeFileSync(
      join(sdkDir, "package.json"),
      JSON.stringify({ name: name.split("/").at(-1), main: "index.js" }),
    );
  }
  writeTailscaleSetupUploadPackage(dir, uploadConfig);
  writeFileSync(
    join(dir, "runner.mjs"),
    [
      'import { handler } from "./index.mjs";',
      "try {",
      "  const result = await handler();",
      '  process.stdout.write("\\n" + JSON.stringify({ ok: true, result }));',
      "} catch (error) {",
      '  process.stdout.write("\\n" + JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));',
      "  process.exitCode = 1;",
      "}",
    ].join("\n"),
  );
  const recordPath = join(dir, "s3-records.json");
  const ssmRecordPath = join(dir, "ssm-record.json");
  const result = spawnSync(
    process.execPath,
    ["--no-strip-types", "runner.mjs"],
    {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_PATH: runtimeModules,
        FAKE_S3_OUT: recordPath,
        FAKE_S3_FAIL_ON: options.s3FailOn ?? "",
        FAKE_SSM_OUT: ssmRecordPath,
        FAKE_SSM_MODE: options.ssmMode ?? "ok",
        FAKE_SSM_VALUE: options.ssmValue ?? AUTH_KEY_SENTINEL,
      },
    },
  );
  expect(result.error).toBeUndefined();
  const lines = result.stdout.trim().split("\n");
  const rawSummary: unknown = JSON.parse(lines.at(-1) ?? "");
  const summary = isRecord(rawSummary) ? rawSummary : {};
  const readRecords = (path: string): Record<string, unknown>[] => {
    if (!existsSync(path)) return [];
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw.filter(isRecord);
  };
  const readSsmRecord = (): Record<string, unknown> | undefined => {
    if (!existsSync(ssmRecordPath)) return undefined;
    const raw: unknown = JSON.parse(readFileSync(ssmRecordPath, "utf8"));
    return isRecord(raw) ? raw : undefined;
  };
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    summary,
    records: readRecords(recordPath),
    ssmRecord: readSsmRecord(),
    handlerSource: readFileSync(join(dir, "handler.mjs"), "utf8"),
    entrySource: readFileSync(join(dir, "index.mjs"), "utf8"),
    configJson: readFileSync(join(dir, "config.json"), "utf8"),
    packageEntries: readdirSync(dir).sort(),
  };
};

describe("tailscale setup upload trigger handler", () => {
  beforeAll(() => {
    vi.stubEnv("CDK_DEFAULT_ACCOUNT", TEST_ACCOUNT);
    vi.stubEnv("CDK_DEFAULT_REGION", "eu-west-2");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("builds the public upload config from the rendered setup script", () => {
    const config = tailscaleConfig({ instanceName: "custom-tailscale" });
    const uploadConfig = buildTailscaleSetupUploadConfig(config);
    const rendered = renderTailscaleSetupScript(config);
    expect(uploadConfig.bucketName).toBe("opencode-lightsail-123456789012");
    expect(uploadConfig.objectKey).toBe(
      "tailscale/custom-tailscale/tailscale-setup.sh",
    );
    expect(uploadConfig.authKeyObject).toBe(
      "tailscale/custom-tailscale/auth-key",
    );
    expect(uploadConfig.authKeyParameterName).toBe(
      "/opencode-lightsail/custom-tailscale/tailscale-auth-key",
    );
    expect(uploadConfig.region).toBe("eu-west-2");
    expect(uploadConfig.setupScript).toBe(rendered);
    expect(uploadConfig.setupScriptSha256).toBe(
      createHash("sha256").update(rendered, "utf8").digest("hex"),
    );
    expect(uploadConfig.triggerInputSha256).toMatch(/^[0-9a-f]{64}$/);
    const packageDir = tempDir();
    writeTailscaleSetupUploadPackage(packageDir, uploadConfig);
    const packageEntries = readdirSync(packageDir).sort();
    const handlerSource = readFileSync(join(packageDir, "handler.mjs"), "utf8");
    const entrySource = readFileSync(join(packageDir, "index.mjs"), "utf8");
    const configJson = readFileSync(join(packageDir, "config.json"), "utf8");
    expect(packageEntries).toEqual(["config.json", "handler.mjs", "index.mjs"]);
    expect(packageEntries.some((entry) => entry.endsWith(".ts"))).toBe(false);
    expect(packageEntries.some((entry) => entry.endsWith(".js"))).toBe(false);
    expect(entrySource).toBe(readAsset("tailscale-setup-upload-wrapper.mjs"));
    expect(handlerSource).toContain("export const createHandler");
    expect(handlerSource).not.toContain("interface ");
    expect(handlerSource).not.toContain("import type");
    expect(handlerSource).not.toContain("satisfies ");
    expect(handlerSource).not.toContain("module.exports");
    expect(handlerSource).toContain("//# sourceURL=handler.mjs");
    expect(entrySource).toContain('import { readFileSync } from "node:fs"');
    expect(entrySource).toContain(
      'import { createRequire } from "node:module"',
    );
    expect(entrySource).toContain(
      'import { createHandler } from "./handler.mjs"',
    );
    expect(entrySource).toContain(
      "const require = createRequire(import.meta.url)",
    );
    expect(entrySource).toContain('require("@aws-sdk/client-s3")');
    expect(entrySource).toContain('require("@aws-sdk/client-ssm")');
    expect(entrySource).toContain('new URL("./config.json", import.meta.url)');
    expect(entrySource).toContain(
      "export const handler = createHandler(config, S3, SSM)",
    );
    expect(entrySource).not.toContain("module.exports");
    expect(entrySource).not.toContain("handler.ts");
    expect(entrySource).not.toContain("index.js");
    expect(configJson).toContain(
      '"objectKey": "tailscale/custom-tailscale/tailscale-setup.sh"',
    );
    expect(configJson).toContain(
      '"authKeyObject": "tailscale/custom-tailscale/auth-key"',
    );
    expect(configJson).toContain(
      '"authKeyParameterName": "/opencode-lightsail/custom-tailscale/tailscale-auth-key"',
    );
    expect(configJson).toContain(JSON.stringify(rendered).slice(1, -1));
  });

  it("changes the trigger input hash for setup script, parameter name, and replacement config changes", () => {
    const base = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const same = buildTailscaleSetupUploadConfig(tailscaleConfig());
    expect(same.triggerInputSha256).toBe(base.triggerInputSha256);
    const hostname = buildTailscaleSetupUploadConfig(
      tailscaleConfig({ tailscaleHostname: "other.tail1234.ts.net" }),
    );
    expect(hostname.setupScript).not.toBe(base.setupScript);
    expect(hostname.triggerInputSha256).not.toBe(base.triggerInputSha256);
    const version = buildTailscaleSetupUploadConfig(
      tailscaleConfig({ opencodeVersion: "2.7.0" }),
    );
    expect(version.setupScript).toBe(base.setupScript);
    expect(version.triggerInputSha256).not.toBe(base.triggerInputSha256);
    const bundle = buildTailscaleSetupUploadConfig(
      tailscaleConfig({ bundleId: "large_3_0" }),
    );
    expect(bundle.setupScript).toBe(base.setupScript);
    expect(bundle.triggerInputSha256).not.toBe(base.triggerInputSha256);
    const instance = buildTailscaleSetupUploadConfig(
      tailscaleConfig({ instanceName: "other-box" }),
    );
    expect(instance.setupScript).not.toBe(base.setupScript);
    expect(instance.objectKey).not.toBe(base.objectKey);
    expect(instance.triggerInputSha256).not.toBe(base.triggerInputSha256);
    const parameterName = buildTailscaleSetupUploadConfig(
      tailscaleConfig({
        tailscaleAuthKeyParameterName: "/custom/tailscale/auth-key",
      }),
    );
    expect(parameterName.setupScript).toBe(base.setupScript);
    expect(parameterName.authKeyParameterName).toBe(
      "/custom/tailscale/auth-key",
    );
    expect(parameterName.triggerInputSha256).not.toBe(base.triggerInputSha256);
  });

  it("reads the SecureString with decryption, uploads the auth key object first then the setup script, and returns a safe summary", () => {
    const config = tailscaleConfig({ instanceName: "custom-tailscale" });
    const uploadConfig = buildTailscaleSetupUploadConfig(config);
    const result = runHandler(uploadConfig, {
      ssmValue: AUTH_KEY_SENTINEL,
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.ssmRecord).toMatchObject({
      config: { region: "eu-west-2" },
      input: {
        Name: "/opencode-lightsail/custom-tailscale/tailscale-auth-key",
        WithDecryption: true,
      },
    });
    expect(result.records).toHaveLength(2);
    const [authRecord, setupRecord] = result.records;
    expect(authRecord).toBeDefined();
    expect(setupRecord).toBeDefined();
    expect(authRecord.config).toEqual({ region: "eu-west-2" });
    const authInput = isRecord(authRecord.input) ? authRecord.input : {};
    expect(authInput.Bucket).toBe("opencode-lightsail-123456789012");
    expect(authInput.Key).toBe("tailscale/custom-tailscale/auth-key");
    expect(authInput.ContentType).toBe("text/plain");
    expect(authInput.Body).toBe(AUTH_KEY_SENTINEL);
    const setupInput = isRecord(setupRecord.input) ? setupRecord.input : {};
    expect(setupInput.Bucket).toBe("opencode-lightsail-123456789012");
    expect(setupInput.Key).toBe(
      "tailscale/custom-tailscale/tailscale-setup.sh",
    );
    expect(setupInput.ContentType).toBe("text/x-shellscript");
    expect(setupInput.Body).toBe(uploadConfig.setupScript);
    expect(setupInput.Body).toBe(renderTailscaleSetupScript(config));
    expect(result.summary).toMatchObject({
      ok: true,
      result: {
        bucket: "opencode-lightsail-123456789012",
        key: "tailscale/custom-tailscale/tailscale-setup.sh",
        sha256: uploadConfig.setupScriptSha256,
        etag: '"fake-etag"',
        authKey: {
          bucket: "opencode-lightsail-123456789012",
          key: "tailscale/custom-tailscale/auth-key",
        },
      },
    });
    expect(result.stdout).toContain("Tailscale auth key uploaded");
    expect(result.stdout).toContain("Tailscale setup script uploaded");
    expect(result.stdout.indexOf("Tailscale auth key uploaded")).toBeLessThan(
      result.stdout.indexOf("Tailscale setup script uploaded"),
    );
    expect(result.stdout).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.stderr).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.stdout).not.toContain("#!/bin/bash");
    expect(result.stdout).not.toContain(uploadConfig.setupScript);
    expect(result.handlerSource).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.configJson).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.packageEntries).toEqual([
      "config.json",
      "handler.mjs",
      "index.mjs",
      "runner.mjs",
      "s3-records.json",
      "ssm-record.json",
    ]);
  });

  it("does not log the uploaded setup script body or auth key value", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(
      {
        ...uploadConfig,
        setupScript: "#!/bin/bash\nSECRET_SENTINEL\n",
      },
      { ssmValue: AUTH_KEY_SENTINEL },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("SECRET_SENTINEL");
    expect(result.stdout).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.stderr).not.toContain(AUTH_KEY_SENTINEL);
    const setupRecord = result.records[1];
    const input = isRecord(setupRecord.input) ? setupRecord.input : {};
    expect(input.Body).toBe("#!/bin/bash\nSECRET_SENTINEL\n");
  });

  it("fails fast with an actionable message naming the parameter when the SecureString is missing or unreadable", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const cases: Array<[string, RegExp]> = [
      ["not-found", /not found/],
      ["access-denied", /access denied/],
      ["kms-denied", /KMS/],
      ["kms-not-found", /KMS/],
      ["other-error", /unreadable/],
      ["missing-parameter", /missing or empty/],
      ["empty-value", /missing or empty/],
      ["blank-value", /missing or empty/],
      ["plain-string", /not a SecureString/],
    ];
    for (const [ssmMode, reason] of cases) {
      const result = runHandler(uploadConfig, {
        ssmMode,
        ssmValue: AUTH_KEY_SENTINEL,
      });
      expect(result.status, ssmMode).not.toBe(0);
      expect(result.summary.ok, ssmMode).toBe(false);
      const error =
        isRecord(result.summary) && typeof result.summary.error === "string"
          ? result.summary.error
          : "";
      expect(error, ssmMode).toContain(
        "/opencode-lightsail/opencode-lightsail/tailscale-auth-key",
      );
      expect(error, ssmMode).toMatch(reason);
      expect(error, ssmMode).toContain("SecureString");
      expect(error, ssmMode).toContain("aws ssm put-parameter");
      expect(error, ssmMode).not.toContain("alias/aws/ssm");
      expect(error, ssmMode).not.toContain("grant kms:Decrypt");
      if (ssmMode.startsWith("kms-")) {
        expect(error, ssmMode).toContain("aws/ssm");
        expect(error, ssmMode).toContain("customer-managed");
      }
      expect(result.records, ssmMode).toEqual([]);
      expect(result.stdout, ssmMode).not.toContain(AUTH_KEY_SENTINEL);
      expect(result.stderr, ssmMode).not.toContain(AUTH_KEY_SENTINEL);
    }
  });

  it("stops before uploading the setup script when the auth key upload fails", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, { s3FailOn: "auth" });
    expect(result.status).not.toBe(0);
    expect(result.summary).toEqual({
      ok: false,
      error: "simulated auth key upload failure",
    });
    expect(result.records).toHaveLength(1);
    const first = result.records[0];
    const input = isRecord(first.input) ? first.input : {};
    expect(input.Key).toBe("tailscale/opencode-lightsail/auth-key");
    expect(result.stdout).not.toContain("Tailscale auth key uploaded");
    expect(result.stdout).not.toContain("Tailscale setup script uploaded");
    expect(result.stdout).not.toContain(AUTH_KEY_SENTINEL);
  });

  it("propagates setup-script upload failure after the auth key upload so deployment fails", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, { s3FailOn: "setup" });
    expect(result.status).not.toBe(0);
    expect(result.summary).toEqual({
      ok: false,
      error: "simulated setup upload failure",
    });
    expect(result.records).toHaveLength(2);
    const keys = result.records.map((record) =>
      isRecord(record.input) ? record.input.Key : undefined,
    );
    expect(keys).toEqual([
      "tailscale/opencode-lightsail/auth-key",
      "tailscale/opencode-lightsail/tailscale-setup.sh",
    ]);
    expect(result.stdout).toContain("Tailscale auth key uploaded");
    expect(result.stdout).not.toContain("Tailscale setup script uploaded");
    expect(result.stdout).not.toContain(AUTH_KEY_SENTINEL);
  });
});
