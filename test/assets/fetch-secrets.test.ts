import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractInstalledFile, renderFixture } from "../helpers.ts";

const script = renderFixture();
const fetch = extractInstalledFile(
  script,
  "/opt/opencode/bin/fetch-secrets.sh",
);

const FAKE_AWS = `#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >> "\${FAKE_AWS_LOG}"
case "\${1:-} \${2:-}" in
  "ssm get-parameter")
    op="get"
    ;;
  "ssm put-parameter")
    op="put"
    ;;
  *)
    echo "unexpected aws invocation: $*" >&2
    exit 99
    ;;
esac
if [ "\${op}" = "get" ]; then
  count="$(cat "\${FAKE_AWS_STATE}/get-count" 2>/dev/null || echo 0)"
  count=$((count + 1))
  printf '%s' "\${count}" > "\${FAKE_AWS_STATE}/get-count"
  case "\${FAKE_AWS_MODE:-existing}" in
    existing)
      jq -n --arg v "$(cat "\${FAKE_AWS_PARAM}")" '{Parameter:{Value:$v}}'
      ;;
    missing)
      if [ "\${count}" -gt 1 ]; then
        jq -n --arg v "$(cat "\${FAKE_AWS_PARAM}")" '{Parameter:{Value:$v}}'
        exit 0
      fi
      echo "An error occurred (ParameterNotFound) when calling the GetParameter operation: Parameter not found." >&2
      exit 254
      ;;
    denied-once)
      if [ "\${count}" -eq 1 ]; then
        echo "An error occurred (AccessDeniedException) when calling the GetParameter operation: Access Denied" >&2
        exit 254
      fi
      jq -n --arg v "$(cat "\${FAKE_AWS_PARAM}")" '{Parameter:{Value:$v}}'
      ;;
    kms)
      echo "An error occurred (KMSInvalidStateException) when calling the GetParameter operation: decrypt failed" >&2
      exit 254
      ;;
    generic)
      echo "An error occurred (InternalServerError) when calling the GetParameter operation: boom" >&2
      exit 254
      ;;
  esac
elif [ "\${op}" = "put" ]; then
  count="$(cat "\${FAKE_AWS_STATE}/put-count" 2>/dev/null || echo 0)"
  count=$((count + 1))
  printf '%s' "\${count}" > "\${FAKE_AWS_STATE}/put-count"
  if [ "\${FAKE_AWS_PUT_MODE:-ok}" = "already-exists" ]; then
    echo "An error occurred (ParameterAlreadyExists) when calling the PutParameter operation: The parameter already exists." >&2
    exit 254
  fi
  if [ "\${FAKE_AWS_PUT_MODE:-ok}" = "denied" ]; then
    echo "An error occurred (AccessDeniedException) when calling the PutParameter operation: Access Denied" >&2
    exit 254
  fi
  prev=""
  value=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --value)
        value="$2"
        shift 2
        ;;
      *) shift ;;
    esac
  done
  if [ "\${value#file://}" = "\${value}" ]; then
    echo "expected file:// value argument" >&2
    exit 98
  fi
  cp "\${value#file://}" "\${FAKE_AWS_PARAM}"
fi
`;

const tempRoots: string[] = [];
afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

interface Harness {
  root: string;
  target: string;
  parameterFile: string;
  log: string;
  run: (env?: Record<string, string>) => {
    status: number | null;
    stdout: string;
    stderr: string;
  };
}

const createHarness = (): Harness => {
  mkdirSync("/tmp/opencode", { recursive: true });
  const root = mkdtempSync(join("/tmp/opencode", "opencode-bazook-secrets-"));
  tempRoots.push(root);
  const binDir = join(root, "bin");
  const stateDir = join(root, "state");
  mkdirSync(binDir);
  mkdirSync(stateDir);
  const target = join(root, "secrets.env");
  const parameterFile = join(root, "parameter.txt");
  const log = join(root, "aws.log");
  const scriptPath = join(root, "fetch-secrets.sh");
  const rendered = fetch
    .replace('TARGET="/opt/opencode/secrets.env"', `TARGET="${target}"`)
    .replaceAll("ATTEMPTS=40", "ATTEMPTS=3")
    .replaceAll("SLEEP_SECONDS=15", "SLEEP_SECONDS=0");
  writeFileSync(scriptPath, rendered, { mode: 0o755 });
  chmodSync(scriptPath, 0o755);
  const awsPath = join(binDir, "aws");
  writeFileSync(awsPath, FAKE_AWS, { mode: 0o755 });
  chmodSync(awsPath, 0o755);
  return {
    root,
    target,
    parameterFile,
    log,
    run: (env = {}) => {
      const result = spawnSync("bash", [scriptPath], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          FAKE_AWS_LOG: log,
          FAKE_AWS_STATE: stateDir,
          FAKE_AWS_PARAM: parameterFile,
          ...env,
        },
      });
      if (result.error) throw result.error;
      return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    },
  };
};

describe("fetch-secrets.sh", () => {
  it("targets the SSM secrets parameter, region, and secrets file", () => {
    expect(fetch).toContain(
      'PARAMETER_NAME="/opencode-bazook/opencode-bazook/secrets.env"',
    );
    expect(fetch).toContain('REGION="eu-west-2"');
    expect(fetch).toContain('TARGET="/opt/opencode/secrets.env"');
    expect(fetch).not.toContain("BUCKET=");
    expect(fetch).not.toContain("s3://");
    expect(fetch).not.toContain("aws s3");
    expect(fetch).not.toContain("lightsail");
    expect(fetch).not.toContain("wait_for_bucket");
  });

  it("reads with decryption and writes the existing SSM value with 0600 permissions", () => {
    const harness = createHarness();
    writeFileSync(
      harness.parameterFile,
      "OPENCODE_PASSWORD=abc123\nANTHROPIC_API_KEY=provider-secret\n",
    );
    const result = harness.run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toMatch(/provider-secret/);
    expect(readFileSync(harness.target, "utf8")).toContain(
      "OPENCODE_PASSWORD=abc123",
    );
    expect(readFileSync(harness.target, "utf8")).toContain(
      "ANTHROPIC_API_KEY=provider-secret",
    );
    expect(statSync(harness.target).mode & 0o777).toBe(0o600);
    const calls = readFileSync(harness.log, "utf8");
    expect(calls).toContain(
      "ssm get-parameter --name /opencode-bazook/opencode-bazook/secrets.env --with-decryption --region eu-west-2",
    );
    expect(calls).not.toContain("put-parameter");
    expect(calls).not.toContain("provider-secret");
    expect(result.stdout).toContain("loaded secrets from SSM parameter");
    expect(result.stdout).not.toContain("provider-secret");
  });

  it("generates OPENCODE_PASSWORD and PutParameters without overwrite when absent", () => {
    const harness = createHarness();
    const result = harness.run({ FAKE_AWS_MODE: "missing" });
    expect(result.status, result.stderr).toBe(0);
    const targetValue = readFileSync(harness.target, "utf8");
    expect(targetValue).toMatch(/^OPENCODE_PASSWORD=[0-9a-f]{64}\n$/);
    expect(statSync(harness.target).mode & 0o777).toBe(0o600);
    const paramValue = readFileSync(harness.parameterFile, "utf8");
    expect(paramValue).toBe(targetValue);
    const calls = readFileSync(harness.log, "utf8");
    const putLine = calls
      .split("\n")
      .find((line) => line.startsWith("ssm put-parameter"));
    expect(putLine).toContain("--type SecureString");
    expect(putLine).toContain(
      "--name /opencode-bazook/opencode-bazook/secrets.env",
    );
    expect(putLine).toContain("--value file://");
    expect(putLine).not.toContain("--overwrite");
    expect(putLine).not.toContain(targetValue.trim());
    expect(calls).not.toContain(targetValue.trim());
    expect(result.stdout).toContain("created SSM parameter");
    expect(result.stdout).not.toContain(targetValue.trim());
  });

  it("re-reads the existing parameter after ParameterAlreadyExists", () => {
    const harness = createHarness();
    writeFileSync(harness.parameterFile, "OPENCODE_PASSWORD=already-set\n");
    const result = harness.run({
      FAKE_AWS_MODE: "missing",
      FAKE_AWS_PUT_MODE: "already-exists",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(harness.target, "utf8")).toBe(
      "OPENCODE_PASSWORD=already-set\n",
    );
    expect(statSync(harness.target).mode & 0o777).toBe(0o600);
    const calls = readFileSync(harness.log, "utf8");
    expect(calls).toContain("ssm put-parameter");
    expect(calls.match(/ssm get-parameter/g)).toHaveLength(2);
    expect(result.stdout).toContain("already exists; loading existing value");
    expect(result.stdout).not.toContain("already-set");
  });

  it("retries transient access denied while permissions propagate", () => {
    const harness = createHarness();
    writeFileSync(harness.parameterFile, "OPENCODE_PASSWORD=retry-secret\n");
    const result = harness.run({ FAKE_AWS_MODE: "denied-once" });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(harness.target, "utf8")).toBe(
      "OPENCODE_PASSWORD=retry-secret\n",
    );
    expect(result.stdout).toContain(
      "access to SSM parameter /opencode-bazook/opencode-bazook/secrets.env denied while permissions propagate (attempt 1/3); retrying",
    );
  });

  it("fails with actionable errors for KMS, access, and unexpected failures", () => {
    const kms = createHarness();
    const kmsResult = kms.run({ FAKE_AWS_MODE: "kms" });
    expect(kmsResult.status, kmsResult.stderr).toBe(1);
    expect(kmsResult.stderr).toContain("cannot decrypt SSM parameter");
    expect(kmsResult.stderr).toContain(
      "/opencode-bazook/opencode-bazook/secrets.env",
    );

    const generic = createHarness();
    const genericResult = generic.run({ FAKE_AWS_MODE: "generic" });
    expect(genericResult.status, genericResult.stderr).toBe(1);
    expect(genericResult.stderr).toContain("cannot read SSM parameter");
    expect(genericResult.stderr).toContain("ssm:GetParameter");

    const deniedPut = createHarness();
    writeFileSync(deniedPut.parameterFile, "OPENCODE_PASSWORD=existing\n");
    const deniedPutResult = deniedPut.run({
      FAKE_AWS_MODE: "missing",
      FAKE_AWS_PUT_MODE: "denied",
    });
    expect(deniedPutResult.status, deniedPutResult.stderr).toBe(1);
    expect(deniedPutResult.stderr).toContain("cannot create SSM parameter");
    expect(deniedPutResult.stderr).toContain("ssm:PutParameter");
  });

  it("never logs or embeds secret values and uses restrictive permissions", () => {
    expect(fetch).toContain("umask 077");
    expect(fetch).toContain("chmod 0600");
    expect(fetch).toContain("--with-decryption");
    expect(fetch).toContain("openssl rand -hex 32");
    expect(fetch).toContain(
      'aws ssm put-parameter --name "${PARAMETER_NAME}" --type SecureString --value "file://${TMP_FILE}" --region "${REGION}"',
    );
    const putCommand = fetch
      .split("\n")
      .find((line) => line.includes("aws ssm put-parameter --name"));
    expect(putCommand).toBeDefined();
    expect(putCommand).not.toContain("--overwrite");
    expect(fetch).not.toMatch(/OPENCODE_PASSWORD=[0-9a-f]{16,}/);
    expect(fetch).toContain("file://${TMP_FILE}");
  });

  it("passes bash syntax checks and has no unresolved placeholders", () => {
    const rendered = renderFixture();
    const renderedFetch = extractInstalledFile(
      rendered,
      "/opt/opencode/bin/fetch-secrets.sh",
    );
    expect(renderedFetch).not.toContain("__SECRETS_PARAMETER_NAME__");
    expect(renderedFetch).toContain(
      'PARAMETER_NAME="/opencode-bazook/opencode-bazook/secrets.env"',
    );
    expect(renderedFetch.match(/__[A-Z_]+__/g) ?? []).toEqual([]);
    expect(spawnSync("bash", ["-n"], { input: renderedFetch }).status).toBe(0);
  });
});
