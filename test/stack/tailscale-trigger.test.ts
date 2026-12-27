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
const FAKE_ACCESS_KEY_ID = "AKIAFAKELIGHTSAILKEY";
const FAKE_SECRET_ACCESS_KEY = "fake-lightsail-secret-DO-NOT-LEAK";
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

const retryLogsFrom = (stdout: string): Record<string, unknown>[] =>
  stdout.split("\n").flatMap((line): Record<string, unknown>[] => {
    try {
      const parsed: unknown = JSON.parse(line);
      return isRecord(parsed) &&
        parsed.message === "Retrying S3 upload after retryable error"
        ? [parsed]
        : [];
    } catch {
      return [];
    }
  });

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
    if (process.env.FAKE_CALLS_OUT) {
      fs.appendFileSync(
        process.env.FAKE_CALLS_OUT,
        JSON.stringify({ call: "s3:PutObject", key: command.input.Key }) + "\\n",
      );
    }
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
    const key = command.input.Key || "";
    const planRaw = process.env.FAKE_S3_PLAN;
    if (planRaw) {
      const plan = JSON.parse(planRaw);
      const kind = key.endsWith("/auth-key")
        ? "auth"
        : key.endsWith("/tailscale-setup.sh")
          ? "setup"
          : "";
      const failures = Array.isArray(plan[kind]) ? plan[kind] : [];
      const sameKeyAttempts = records.filter((entry) => {
        const entryKey =
          entry && entry.input && typeof entry.input.Key === "string"
            ? entry.input.Key
            : "";
        return kind === "auth"
          ? entryKey.endsWith("/auth-key")
          : entryKey.endsWith("/tailscale-setup.sh");
      }).length;
      const failure = failures[sameKeyAttempts - 1];
      if (failure) {
        const error = new Error(
          failure.message || failure.name || failure.code || "simulated s3 failure",
        );
        if (failure.name) error.name = failure.name;
        if (failure.code) error.code = failure.code;
        if (failure.statusCode !== undefined) {
          error.$metadata = { httpStatusCode: failure.statusCode };
        }
        throw error;
      }
    }
    const failOn = process.env.FAKE_S3_FAIL_ON;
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
    if (process.env.FAKE_CALLS_OUT) {
      fs.appendFileSync(
        process.env.FAKE_CALLS_OUT,
        JSON.stringify({ call: "ssm:GetParameter" }) + "\\n",
      );
    }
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

const fakeLightsailModule = `"use strict";
const fs = require("node:fs");
const accessKeyId = ${JSON.stringify(FAKE_ACCESS_KEY_ID)};
const secretAccessKey = ${JSON.stringify(FAKE_SECRET_ACCESS_KEY)};
const logCall = (call, input, config) => {
  if (!process.env.FAKE_CALLS_OUT) return;
  fs.appendFileSync(
    process.env.FAKE_CALLS_OUT,
    JSON.stringify({ call, input, config }) + "\\n",
  );
};
class CreateBucketAccessKeyCommand {
  constructor(input) {
    this.input = input;
  }
}
class DeleteBucketAccessKeyCommand {
  constructor(input) {
    this.input = input;
  }
}
class LightsailClient {
  constructor(config) {
    this.config = config;
  }
  async send(command) {
    const mode = process.env.FAKE_LIGHTSAIL_MODE || "ok";
    if (command instanceof CreateBucketAccessKeyCommand) {
      logCall("lightsail:CreateBucketAccessKey", command.input, this.config);
      if (mode === "create-fail") {
        const error = new Error("simulated create access key failure");
        error.name = "AccessDeniedException";
        throw error;
      }
      if (mode === "missing-access-key-id") {
        return { accessKey: { secretAccessKey } };
      }
      if (mode === "blank-access-key-id") {
        return { accessKey: { accessKeyId: "  ", secretAccessKey } };
      }
      if (mode === "missing-secret-access-key") {
        return { accessKey: { accessKeyId } };
      }
      if (mode === "blank-secret-access-key") {
        return { accessKey: { accessKeyId, secretAccessKey: " \\n " } };
      }
      if (mode === "missing-access-key") {
        return {};
      }
      if (mode === "inactive-status") {
        return {
          accessKey: {
            accessKeyId,
            secretAccessKey,
            status: "Inactive",
          },
        };
      }
      if (mode === "padded-credentials") {
        return {
          accessKey: {
            accessKeyId: "  " + accessKeyId + "\\t",
            secretAccessKey: " \\n" + secretAccessKey + "  ",
            status: "Active",
          },
        };
      }
      return {
        accessKey: {
          accessKeyId,
          secretAccessKey,
          status: "Active",
        },
      };
    }
    if (command instanceof DeleteBucketAccessKeyCommand) {
      logCall("lightsail:DeleteBucketAccessKey", command.input, this.config);
      if (mode === "cleanup-fail") {
        const error = new Error("simulated delete access key failure");
        error.name = "AccessDeniedException";
        throw error;
      }
      return {};
    }
    throw new Error("unexpected lightsail command");
  }
}
module.exports = {
  LightsailClient,
  CreateBucketAccessKeyCommand,
  DeleteBucketAccessKeyCommand,
};
`;

const runHandler = (
  uploadConfig: TailscaleSetupUploadConfig,
  options: {
    s3FailOn?: "auth" | "setup" | "all";
    ssmMode?: string;
    ssmValue?: string;
    lightsailMode?: string;
    s3Plan?: Record<string, unknown>;
    fakeRetryClock?: boolean;
  } = {},
) => {
  const dir = tempDir();
  const runtimeModules = join(tempDir(), "node_modules");
  for (const [name, source] of [
    [join("@aws-sdk", "client-s3"), fakeS3Module],
    [join("@aws-sdk", "client-ssm"), fakeSsmModule],
    [join("@aws-sdk", "client-lightsail"), fakeLightsailModule],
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
  const packageEntries = readdirSync(dir).sort();
  const invokeLines = [
    "try {",
    "  const result = await handler();",
    '  process.stdout.write("\\n" + JSON.stringify({ ok: true, result }));',
    "} catch (error) {",
    '  process.stdout.write("\\n" + JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));',
    "  process.exitCode = 1;",
    "}",
  ];
  const runnerSource = options.fakeRetryClock
    ? [
        'import { appendFileSync, readFileSync } from "node:fs";',
        'import { createRequire } from "node:module";',
        'import { createHandler } from "./handler.mjs";',
        "const require = createRequire(import.meta.url);",
        'const S3 = require("@aws-sdk/client-s3");',
        'const SSM = require("@aws-sdk/client-ssm");',
        'const Lightsail = require("@aws-sdk/client-lightsail");',
        'const config = JSON.parse(readFileSync(new URL("./config.json", import.meta.url), "utf8"));',
        "let nowMs = 0;",
        "const handler = createHandler(config, S3, SSM, Lightsail, {",
        "  now: () => nowMs,",
        "  sleep: async (waitMs) => {",
        '    appendFileSync(process.env.FAKE_SLEEPS_OUT, String(waitMs) + "|");',
        "    nowMs += waitMs;",
        "  },",
        "});",
        ...invokeLines,
      ]
    : ['import { handler } from "./index.mjs";', ...invokeLines];
  writeFileSync(join(dir, "runner.mjs"), runnerSource.join("\n"));
  const recordPath = join(dir, "s3-records.json");
  const ssmRecordPath = join(dir, "ssm-record.json");
  const callsPath = join(dir, "calls.jsonl");
  const sleepsPath = join(dir, "sleeps.txt");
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
        FAKE_LIGHTSAIL_MODE: options.lightsailMode ?? "ok",
        FAKE_CALLS_OUT: callsPath,
        FAKE_S3_PLAN: options.s3Plan ? JSON.stringify(options.s3Plan) : "",
        FAKE_SLEEPS_OUT: sleepsPath,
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
  const readCalls = (): Record<string, unknown>[] => {
    if (!existsSync(callsPath)) return [];
    return readFileSync(callsPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line): unknown => JSON.parse(line))
      .filter(isRecord);
  };
  const readSleeps = (): number[] => {
    if (!existsSync(sleepsPath)) return [];
    return readFileSync(sleepsPath, "utf8")
      .split("|")
      .filter(Boolean)
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value));
  };
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    summary,
    records: readRecords(recordPath),
    calls: readCalls(),
    sleeps: readSleeps(),
    ssmRecord: readSsmRecord(),
    handlerSource: readFileSync(join(dir, "handler.mjs"), "utf8"),
    entrySource: readFileSync(join(dir, "index.mjs"), "utf8"),
    configJson: readFileSync(join(dir, "config.json"), "utf8"),
    packageEntries,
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
    expect(entrySource).toContain('require("@aws-sdk/client-lightsail")');
    expect(entrySource).toContain('new URL("./config.json", import.meta.url)');
    expect(entrySource).toContain(
      "export const handler = createHandler(config, S3, SSM, Lightsail)",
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
    const expectedS3Config = {
      region: "eu-west-2",
      credentials: {
        accessKeyId: FAKE_ACCESS_KEY_ID,
        secretAccessKey: FAKE_SECRET_ACCESS_KEY,
      },
    };
    expect(authRecord.config).toEqual(expectedS3Config);
    expect(setupRecord.config).toEqual(expectedS3Config);
    expect(result.calls.map((call) => call.call)).toEqual([
      "ssm:GetParameter",
      "lightsail:CreateBucketAccessKey",
      "s3:PutObject",
      "s3:PutObject",
      "lightsail:DeleteBucketAccessKey",
    ]);
    expect(result.calls[1]).toMatchObject({
      call: "lightsail:CreateBucketAccessKey",
      config: { region: "eu-west-2" },
      input: { bucketName: "opencode-lightsail-123456789012" },
    });
    expect(result.calls[4]).toMatchObject({
      call: "lightsail:DeleteBucketAccessKey",
      config: { region: "eu-west-2" },
      input: {
        bucketName: "opencode-lightsail-123456789012",
        accessKeyId: FAKE_ACCESS_KEY_ID,
      },
    });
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
    expect(result.stdout).toContain(
      "Deleted ephemeral Lightsail bucket access key",
    );
    expect(result.stdout.indexOf("Tailscale auth key uploaded")).toBeLessThan(
      result.stdout.indexOf("Tailscale setup script uploaded"),
    );
    expect(result.stdout).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.stderr).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(JSON.stringify(result.summary)).not.toContain(
      FAKE_SECRET_ACCESS_KEY,
    );
    expect(result.stdout).not.toContain("credentials");
    expect(result.stdout).not.toContain("#!/bin/bash");
    expect(result.stdout).not.toContain(uploadConfig.setupScript);
    expect(result.handlerSource).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.handlerSource).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.configJson).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.configJson).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.packageEntries).toEqual([
      "config.json",
      "handler.mjs",
      "index.mjs",
    ]);
  });

  it("trims padded access key credentials before constructing S3 and deleting the key", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, {
      lightsailMode: "padded-credentials",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const expectedS3Config = {
      region: "eu-west-2",
      credentials: {
        accessKeyId: FAKE_ACCESS_KEY_ID,
        secretAccessKey: FAKE_SECRET_ACCESS_KEY,
      },
    };
    expect(result.records).toHaveLength(2);
    expect(result.records[0]?.config).toEqual(expectedS3Config);
    expect(result.records[1]?.config).toEqual(expectedS3Config);
    expect(result.calls[4]).toMatchObject({
      call: "lightsail:DeleteBucketAccessKey",
      config: { region: "eu-west-2" },
      input: {
        bucketName: "opencode-lightsail-123456789012",
        accessKeyId: FAKE_ACCESS_KEY_ID,
      },
    });
    expect(JSON.stringify(result.calls)).not.toContain(
      `  ${FAKE_ACCESS_KEY_ID}`,
    );
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(JSON.stringify(result.summary)).not.toContain(
      FAKE_SECRET_ACCESS_KEY,
    );
  });

  it("retries both uploads on InvalidAccessKeyId with one ephemeral key and no secret logs", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, {
      fakeRetryClock: true,
      s3Plan: {
        auth: [
          {
            name: "InvalidAccessKeyId",
            message: "simulated propagation delay",
          },
          {
            name: "InvalidAccessKeyId",
            message: "simulated propagation delay",
          },
        ],
        setup: [
          {
            name: "InvalidAccessKeyId",
            message: "simulated propagation delay",
          },
        ],
      },
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.sleeps).toHaveLength(3);
    for (const waitMs of result.sleeps) {
      expect(waitMs).toBeGreaterThan(0);
      expect(waitMs).toBeLessThanOrEqual(8_000);
      expect(Number.isInteger(waitMs)).toBe(true);
    }
    expect(
      result.sleeps.reduce((total, waitMs) => total + waitMs, 0),
    ).toBeLessThan(42_000);
    const keys = result.records.map((record) => {
      const input = isRecord(record.input) ? record.input : {};
      return input.Key;
    });
    expect(keys).toEqual([
      "tailscale/opencode-lightsail/auth-key",
      "tailscale/opencode-lightsail/auth-key",
      "tailscale/opencode-lightsail/auth-key",
      "tailscale/opencode-lightsail/tailscale-setup.sh",
      "tailscale/opencode-lightsail/tailscale-setup.sh",
    ]);
    const expectedS3Config = {
      region: "eu-west-2",
      credentials: {
        accessKeyId: FAKE_ACCESS_KEY_ID,
        secretAccessKey: FAKE_SECRET_ACCESS_KEY,
      },
    };
    for (const record of result.records) {
      expect(record.config).toEqual(expectedS3Config);
    }
    const createCalls = result.calls.filter(
      (call) => call.call === "lightsail:CreateBucketAccessKey",
    );
    const deleteCalls = result.calls.filter(
      (call) => call.call === "lightsail:DeleteBucketAccessKey",
    );
    expect(createCalls).toHaveLength(1);
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0]?.input).toEqual({
      bucketName: "opencode-lightsail-123456789012",
      accessKeyId: FAKE_ACCESS_KEY_ID,
    });
    expect(
      result.calls.filter((call) => call.call === "s3:PutObject"),
    ).toHaveLength(5);
    const retryLogs = retryLogsFrom(result.stdout);
    expect(retryLogs).toHaveLength(3);
    for (const log of retryLogs) {
      expect(log).toMatchObject({
        bucket: "opencode-lightsail-123456789012",
        error: "InvalidAccessKeyId",
      });
      expect(typeof log.key).toBe("string");
      expect(typeof log.attempt).toBe("number");
      expect(typeof log.waitMs).toBe("number");
      expect(JSON.stringify(log)).not.toContain(FAKE_SECRET_ACCESS_KEY);
      expect(JSON.stringify(log)).not.toContain(AUTH_KEY_SENTINEL);
    }
    expect(result.stdout).toContain("Tailscale auth key uploaded");
    expect(result.stdout).toContain("Tailscale setup script uploaded");
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stdout).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(JSON.stringify(result.summary)).not.toContain(
      FAKE_SECRET_ACCESS_KEY,
    );
    expect(JSON.stringify(result.summary)).not.toContain(AUTH_KEY_SENTINEL);
  });

  it("retries transient network and HTTP 5xx errors then succeeds", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, {
      fakeRetryClock: true,
      s3Plan: {
        auth: [{ code: "ECONNRESET", message: "simulated connection reset" }],
        setup: [
          {
            name: "ServiceException",
            statusCode: 503,
            message: "simulated service unavailable",
          },
        ],
      },
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.records).toHaveLength(4);
    expect(result.sleeps).toHaveLength(2);
    expect(retryLogsFrom(result.stdout).map((log) => log.error)).toEqual([
      "ECONNRESET",
      "HTTP 503",
    ]);
    expect(
      result.calls.filter(
        (call) => call.call === "lightsail:CreateBucketAccessKey",
      ),
    ).toHaveLength(1);
    expect(
      result.calls.filter(
        (call) => call.call === "lightsail:DeleteBucketAccessKey",
      ),
    ).toHaveLength(1);
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
  });

  it("does not retry non-retryable S3 errors and still deletes the ephemeral key", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    for (const name of [
      "AccessDenied",
      "SignatureDoesNotMatch",
      "NoSuchBucket",
      "PermanentRedirect",
    ]) {
      const result = runHandler(uploadConfig, {
        fakeRetryClock: true,
        s3Plan: { auth: [{ name, message: name }] },
      });
      expect(result.status, name).not.toBe(0);
      expect(result.summary, name).toEqual({ ok: false, error: name });
      expect(result.records, name).toHaveLength(1);
      expect(result.sleeps, name).toEqual([]);
      expect(retryLogsFrom(result.stdout), name).toEqual([]);
      expect(
        result.calls.map((call) => call.call),
        name,
      ).toEqual([
        "ssm:GetParameter",
        "lightsail:CreateBucketAccessKey",
        "s3:PutObject",
        "lightsail:DeleteBucketAccessKey",
      ]);
      expect(result.calls[3]?.input, name).toEqual({
        bucketName: "opencode-lightsail-123456789012",
        accessKeyId: FAKE_ACCESS_KEY_ID,
      });
      expect(result.stdout, name).not.toContain(FAKE_SECRET_ACCESS_KEY);
      expect(result.stderr, name).not.toContain(FAKE_SECRET_ACCESS_KEY);
    }
  });

  it("fails safely when the created access key status is not Active", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, {
      lightsailMode: "inactive-status",
    });
    expect(result.status).not.toBe(0);
    expect(result.summary.ok).toBe(false);
    const error =
      isRecord(result.summary) && typeof result.summary.error === "string"
        ? result.summary.error
        : "";
    expect(error).toContain('status "Inactive"');
    expect(error).toContain('expected "Active"');
    expect(result.records).toEqual([]);
    expect(result.calls.map((call) => call.call)).toEqual([
      "ssm:GetParameter",
      "lightsail:CreateBucketAccessKey",
      "lightsail:DeleteBucketAccessKey",
    ]);
    expect(result.calls[2]?.input).toEqual({
      bucketName: "opencode-lightsail-123456789012",
      accessKeyId: FAKE_ACCESS_KEY_ID,
    });
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
  });

  it("bounds retry exhaustion, returns an actionable error, and deletes the ephemeral key", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, {
      fakeRetryClock: true,
      s3Plan: {
        auth: Array.from({ length: 20 }, () => ({
          name: "InvalidAccessKeyId",
          message: "simulated persistent propagation delay",
        })),
      },
    });
    expect(result.status).not.toBe(0);
    expect(result.summary.ok).toBe(false);
    const error =
      isRecord(result.summary) && typeof result.summary.error === "string"
        ? result.summary.error
        : "";
    expect(error).toContain("failed after");
    expect(error).toContain("bounded retry budget exhausted");
    expect(error).toContain("InvalidAccessKeyId");
    expect(error).toContain("opencode-lightsail-123456789012");
    expect(error).toContain("tailscale/opencode-lightsail/auth-key");
    expect(error).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.records.length).toBeGreaterThan(1);
    expect(result.records.length).toBeLessThanOrEqual(10);
    expect(result.sleeps).toHaveLength(result.records.length - 1);
    expect(
      result.sleeps.reduce((total, waitMs) => total + waitMs, 0),
    ).toBeLessThanOrEqual(42_000);
    for (const waitMs of result.sleeps) {
      expect(waitMs).toBeGreaterThan(0);
      expect(waitMs).toBeLessThanOrEqual(8_000);
    }
    const retryLogs = retryLogsFrom(result.stdout);
    expect(retryLogs).toHaveLength(result.records.length - 1);
    expect(retryLogs.map((log) => log.attempt)).toEqual(
      result.records.slice(0, -1).map((_, index) => index + 1),
    );
    for (const log of retryLogs) {
      expect(log.error).toBe("InvalidAccessKeyId");
      expect(JSON.stringify(log)).not.toContain(FAKE_SECRET_ACCESS_KEY);
    }
    const createCalls = result.calls.filter(
      (call) => call.call === "lightsail:CreateBucketAccessKey",
    );
    const deleteCalls = result.calls.filter(
      (call) => call.call === "lightsail:DeleteBucketAccessKey",
    );
    expect(createCalls).toHaveLength(1);
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0]?.input).toEqual({
      bucketName: "opencode-lightsail-123456789012",
      accessKeyId: FAKE_ACCESS_KEY_ID,
    });
    expect(
      result.calls.filter(
        (call) =>
          call.call === "s3:PutObject" &&
          call.key === "tailscale/opencode-lightsail/tailscale-setup.sh",
      ),
    ).toEqual([]);
    expect(result.stdout).toContain(
      "Deleted ephemeral Lightsail bucket access key",
    );
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(JSON.stringify(result.summary)).not.toContain(
      FAKE_SECRET_ACCESS_KEY,
    );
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
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.calls.map((call) => call.call)).toEqual([
      "ssm:GetParameter",
      "lightsail:CreateBucketAccessKey",
      "s3:PutObject",
      "s3:PutObject",
      "lightsail:DeleteBucketAccessKey",
    ]);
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
      expect(
        result.calls.map((call) => call.call),
        ssmMode,
      ).toEqual(["ssm:GetParameter"]);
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
    expect(result.calls.map((call) => call.call)).toEqual([
      "ssm:GetParameter",
      "lightsail:CreateBucketAccessKey",
      "s3:PutObject",
      "lightsail:DeleteBucketAccessKey",
    ]);
    expect(result.calls[3]?.input).toEqual({
      bucketName: "opencode-lightsail-123456789012",
      accessKeyId: FAKE_ACCESS_KEY_ID,
    });
    expect(result.stdout).not.toContain("Tailscale auth key uploaded");
    expect(result.stdout).not.toContain("Tailscale setup script uploaded");
    expect(result.stdout).toContain(
      "Deleted ephemeral Lightsail bucket access key",
    );
    expect(result.stdout).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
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
    expect(result.calls.map((call) => call.call)).toEqual([
      "ssm:GetParameter",
      "lightsail:CreateBucketAccessKey",
      "s3:PutObject",
      "s3:PutObject",
      "lightsail:DeleteBucketAccessKey",
    ]);
    expect(result.stdout).toContain("Tailscale auth key uploaded");
    expect(result.stdout).not.toContain("Tailscale setup script uploaded");
    expect(result.stdout).toContain(
      "Deleted ephemeral Lightsail bucket access key",
    );
    expect(result.stdout).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
  });

  it("fails deployment without uploading when creating the bucket access key fails", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, { lightsailMode: "create-fail" });
    expect(result.status).not.toBe(0);
    expect(result.summary).toEqual({
      ok: false,
      error: "simulated create access key failure",
    });
    expect(result.records).toEqual([]);
    expect(result.calls.map((call) => call.call)).toEqual([
      "ssm:GetParameter",
      "lightsail:CreateBucketAccessKey",
    ]);
    expect(result.stdout).not.toContain(AUTH_KEY_SENTINEL);
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
  });

  it("fails safely when the created access key response is missing credentials and cleans up any created key", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const cases: Array<{
      mode: string;
      error: RegExp;
      deletesKey: boolean;
    }> = [
      {
        mode: "missing-access-key-id",
        error: /did not return an accessKeyId/,
        deletesKey: false,
      },
      {
        mode: "blank-access-key-id",
        error: /did not return an accessKeyId/,
        deletesKey: false,
      },
      {
        mode: "missing-access-key",
        error: /did not return an accessKeyId/,
        deletesKey: false,
      },
      {
        mode: "missing-secret-access-key",
        error: /did not return a secretAccessKey/,
        deletesKey: true,
      },
      {
        mode: "blank-secret-access-key",
        error: /did not return a secretAccessKey/,
        deletesKey: true,
      },
    ];
    for (const { mode, error, deletesKey } of cases) {
      const result = runHandler(uploadConfig, { lightsailMode: mode });
      expect(result.status, mode).not.toBe(0);
      expect(result.summary.ok, mode).toBe(false);
      const message =
        isRecord(result.summary) && typeof result.summary.error === "string"
          ? result.summary.error
          : "";
      expect(message, mode).toMatch(error);
      expect(message, mode).toContain("opencode-lightsail-123456789012");
      expect(result.records, mode).toEqual([]);
      expect(
        result.calls.map((call) => call.call),
        mode,
      ).toEqual(
        deletesKey
          ? [
              "ssm:GetParameter",
              "lightsail:CreateBucketAccessKey",
              "lightsail:DeleteBucketAccessKey",
            ]
          : ["ssm:GetParameter", "lightsail:CreateBucketAccessKey"],
      );
      expect(result.stdout, mode).not.toContain(FAKE_SECRET_ACCESS_KEY);
      expect(result.stderr, mode).not.toContain(FAKE_SECRET_ACCESS_KEY);
      expect(JSON.stringify(result.summary), mode).not.toContain(
        FAKE_SECRET_ACCESS_KEY,
      );
    }
  });

  it("fails deployment with cleanup instructions when deleting the ephemeral key fails after a successful upload", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, {
      lightsailMode: "cleanup-fail",
    });
    expect(result.status).not.toBe(0);
    expect(result.summary.ok).toBe(false);
    const error =
      isRecord(result.summary) && typeof result.summary.error === "string"
        ? result.summary.error
        : "";
    expect(error).toContain("Uploaded the Tailscale setup objects");
    expect(error).toContain("could not confirm deletion of ephemeral");
    expect(error).toContain("opencode-lightsail-123456789012");
    expect(error).toContain(FAKE_ACCESS_KEY_ID);
    expect(error).toContain(
      `aws lightsail delete-bucket-access-key --bucket-name "opencode-lightsail-123456789012" --access-key-id "${FAKE_ACCESS_KEY_ID}" --region "eu-west-2"`,
    );
    expect(error).toContain("at most two access keys");
    expect(error).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.records).toHaveLength(2);
    expect(result.calls.map((call) => call.call)).toEqual([
      "ssm:GetParameter",
      "lightsail:CreateBucketAccessKey",
      "s3:PutObject",
      "s3:PutObject",
      "lightsail:DeleteBucketAccessKey",
    ]);
    expect(result.stderr).toContain(
      "Failed to delete ephemeral Lightsail bucket access key",
    );
    expect(result.stderr).toContain(FAKE_ACCESS_KEY_ID);
    const cleanupStderr: unknown = JSON.parse(result.stderr.trim());
    expect(cleanupStderr).toMatchObject({
      deleteCommand: `aws lightsail delete-bucket-access-key --bucket-name "opencode-lightsail-123456789012" --access-key-id "${FAKE_ACCESS_KEY_ID}" --region "eu-west-2"`,
    });
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(JSON.stringify(result.summary)).not.toContain(
      FAKE_SECRET_ACCESS_KEY,
    );
  });

  it("does not mask an upload failure when cleanup of the ephemeral key also fails", () => {
    const uploadConfig = buildTailscaleSetupUploadConfig(tailscaleConfig());
    const result = runHandler(uploadConfig, {
      s3FailOn: "setup",
      lightsailMode: "cleanup-fail",
    });
    expect(result.status).not.toBe(0);
    expect(result.summary).toEqual({
      ok: false,
      error: "simulated setup upload failure",
    });
    expect(result.records).toHaveLength(2);
    expect(result.calls.map((call) => call.call)).toEqual([
      "ssm:GetParameter",
      "lightsail:CreateBucketAccessKey",
      "s3:PutObject",
      "s3:PutObject",
      "lightsail:DeleteBucketAccessKey",
    ]);
    expect(result.stderr).toContain(
      "Failed to delete ephemeral Lightsail bucket access key",
    );
    expect(result.stderr).toContain(FAKE_ACCESS_KEY_ID);
    const cleanupStderr: unknown = JSON.parse(result.stderr.trim());
    expect(cleanupStderr).toMatchObject({
      deleteCommand: `aws lightsail delete-bucket-access-key --bucket-name "opencode-lightsail-123456789012" --access-key-id "${FAKE_ACCESS_KEY_ID}" --region "eu-west-2"`,
    });
    expect(result.stderr).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(result.stdout).not.toContain(FAKE_SECRET_ACCESS_KEY);
    expect(JSON.stringify(result.summary)).not.toContain(
      FAKE_SECRET_ACCESS_KEY,
    );
  });
});
