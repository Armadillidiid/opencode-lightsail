import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEPLOYMENT } from "../../lib/deployment/constants.ts";
import { renderTailscaleSetupScript } from "../../lib/user-data/render.ts";
import {
  assertShellSyntax,
  extractInstalledFile,
  renderTailscaleFixture,
  TAILSCALE_FIXTURE,
} from "../helpers.ts";

const SETUP_URI =
  "s3://opencode-lightsail-123456789012/tailscale/opencode-lightsail/tailscale-setup.sh";
const AUTH_KEY_URI =
  "s3://opencode-lightsail-123456789012/tailscale/opencode-lightsail/auth-key";
const UPLOAD_SETUP =
  "aws s3 cp tailscale-setup.rendered.sh " + SETUP_URI + " --region eu-west-2";
const UPLOAD_AUTH_KEY =
  "aws s3 cp tailscale-auth.key " + AUTH_KEY_URI + " --region eu-west-2";

const renderedWrapper = extractInstalledFile(
  renderTailscaleFixture(),
  DEPLOYMENT.tailscaleSetupScriptPath,
);
const renderedSetup = renderTailscaleSetupScript(TAILSCALE_FIXTURE);
const setupSha256 = createHash("sha256")
  .update(renderedSetup, "utf8")
  .digest("hex");

const tempDirs: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const fakeAws = `#!/bin/bash
set -euo pipefail
if [ "\${1:-}" != "s3" ] || [ "\${2:-}" != "cp" ]; then
  echo "unexpected aws invocation: $*" >&2
  exit 99
fi
src="\${3:?}"
dst="\${4:?}"
count="$(cat "\${FAKE_AWS_COUNT}" 2>/dev/null || echo 0)"
count=$((count + 1))
printf '%s' "\${count}" > "\${FAKE_AWS_COUNT}"
case "\${FAKE_AWS_MODE:-}" in
  ok)
    cp "\${FAKE_AWS_SOURCE}" "\${dst}"
    ;;
  missing)
    echo "fatal error: An error occurred (404) when calling the HeadObject operation: Key 'invalid' does not exist" >&2
    exit 254
    ;;
  denied)
    echo "An error occurred (AccessDenied) when calling the CopyObject operation: Access Denied" >&2
    exit 1
    ;;
  denied-once)
    if [ "\${count}" -eq 1 ]; then
      echo "An error occurred (AccessDenied) when calling the CopyObject operation: Access Denied" >&2
      exit 1
    fi
    cp "\${FAKE_AWS_SOURCE}" "\${dst}"
    ;;
  missing-once)
    if [ "\${count}" -eq 1 ]; then
      echo "fatal error: An error occurred (404) when calling the HeadObject operation: Key 'invalid' does not exist" >&2
      exit 254
    fi
    cp "\${FAKE_AWS_SOURCE}" "\${dst}"
    ;;
  mismatch)
    cp "\${FAKE_AWS_MISMATCH}" "\${dst}"
    ;;
  other)
    echo "An error occurred (InternalError) when calling the CopyObject operation" >&2
    exit 1
    ;;
  *)
    echo "unexpected FAKE_AWS_MODE: \${FAKE_AWS_MODE:-}" >&2
    exit 98
    ;;
esac
`;

const runWrapper = (options: {
  mode: string;
  args?: string[];
  source?: string;
  mismatch?: string;
}) => {
  const dir = tempDir("opencode-wrapper-");
  const binDir = join(dir, "bin");
  mkdirSync(binDir);
  writeFileSync(join(binDir, "aws"), fakeAws);
  writeFileSync(join(binDir, "sleep"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(binDir, "aws"), 0o755);
  chmodSync(join(binDir, "sleep"), 0o755);

  const wrapperPath = join(dir, "tailscale-setup.sh");
  writeFileSync(wrapperPath, renderedWrapper);
  const sourcePath = join(dir, "source.sh");
  writeFileSync(sourcePath, options.source ?? renderedSetup);
  const mismatchPath = join(dir, "mismatch.sh");
  writeFileSync(
    mismatchPath,
    options.mismatch ?? renderedSetup + "\n# stale object\n",
  );
  const countPath = join(dir, "count");
  const tmpRoot = join(dir, "tmp");
  mkdirSync(tmpRoot);

  const result = spawnSync(
    "bash",
    [wrapperPath, ...(options.args ?? ["--help"])],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: binDir + ":" + (process.env.PATH ?? ""),
        TMPDIR: tmpRoot,
        FAKE_AWS_MODE: options.mode,
        FAKE_AWS_SOURCE: sourcePath,
        FAKE_AWS_MISMATCH: mismatchPath,
        FAKE_AWS_COUNT: countPath,
      },
    },
  );
  expect(result.error).toBeUndefined();
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    tmpLeftovers: readdirSync(tmpRoot).filter((name) =>
      name.startsWith("opencode-tailscale-setup."),
    ),
    attempts: (() => {
      try {
        return Number(readFileSync(countPath, "utf8"));
      } catch {
        return 0;
      }
    })(),
  };
};

describe("tailscale-setup-wrapper.sh", () => {
  it("passes bash syntax and embeds only public configuration and the expected hash", () => {
    assertShellSyntax("bash", renderedWrapper);
    expect(renderedWrapper).toContain('B="opencode-lightsail-123456789012"');
    expect(renderedWrapper).toContain('R="eu-west-2"');
    expect(renderedWrapper).toContain(
      'K="tailscale/opencode-lightsail/tailscale-setup.sh"',
    );
    expect(renderedWrapper).toContain(
      'AK="tailscale/opencode-lightsail/auth-key"',
    );
    expect(renderedWrapper).toContain('SHA="' + setupSha256 + '"');
    expect(renderedWrapper).toContain(
      'W="/opt/opencode/bin/tailscale-setup.sh"',
    );
    expect(renderedWrapper.match(/__[A-Z_]+__/g) ?? []).toEqual([]);
    expect(renderedWrapper).not.toContain("tskey-");
    expect(renderedWrapper).not.toContain("OPENCODE_PASSWORD");
    expect(renderedWrapper).not.toMatch(/\bset\s+-x\b|xtrace/);
    expect(renderedWrapper).not.toContain("aws s3 rm");
    expect(renderedWrapper).not.toMatch(/tailscale\s+(?:serve|funnel)\s+reset/);
  });

  it("downloads, verifies, executes the configured script with args, and cleans temp files", () => {
    const result = runWrapper({ mode: "ok", args: ["--help"] });
    expect({ status: result.status, stderr: result.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(result.stdout).toContain("apply [--reauth]|remove|status");
    expect(result.tmpLeftovers).toEqual([]);
  });

  it("retries a missing bucket object while deployment uploads it, then succeeds", () => {
    const result = runWrapper({ mode: "missing-once", args: ["--help"] });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("apply [--reauth]|remove|status");
    expect(result.stderr).toContain("waiting for setup script upload (1/20)");
    expect(result.stderr).not.toContain("tailscale setup script missing at");
    expect(result.attempts).toBe(2);
    expect(result.tmpLeftovers).toEqual([]);
  });

  it("fails clearly with render/upload instructions after retrying a missing bucket object", () => {
    const result = runWrapper({ mode: "missing", args: ["apply"] });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      "tailscale setup script missing at " + SETUP_URI,
    );
    expect(result.stderr).toContain(
      "pnpm render:tailscale-setup [same -c flags] > tailscale-setup.rendered.sh",
    );
    expect(result.stderr).toContain(UPLOAD_SETUP);
    expect(result.stderr).toContain(UPLOAD_AUTH_KEY);
    expect(result.stderr).toContain(
      "then rerun: sudo /opt/opencode/bin/tailscale-setup.sh apply",
    );
    expect(result.stderr).toContain("waiting for setup script upload (1/20)");
    expect(result.stderr).toContain("waiting for setup script upload (19/20)");
    expect(result.attempts).toBe(20);
    expect(result.stdout).toBe("");
    expect(result.tmpLeftovers).toEqual([]);
  });

  it("rejects a stale or wrong-context script by SHA-256 without executing it", () => {
    const result = runWrapper({ mode: "mismatch", args: ["--help"] });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("does not match this deployment");
    expect(result.stderr).toContain("expected " + setupSha256);
    expect(result.stderr).toContain("stale or wrong-context object");
    expect(result.stderr).toContain(UPLOAD_SETUP);
    expect(result.attempts).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.tmpLeftovers).toEqual([]);
  });

  it("retries access denied while bucket permissions propagate, then succeeds", () => {
    const result = runWrapper({ mode: "denied-once", args: ["--help"] });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("apply [--reauth]|remove|status");
    expect(result.stderr).toContain(
      "access to " +
        SETUP_URI +
        " denied while permissions propagate (attempt 1/40); retrying",
    );
    expect(result.stderr).not.toContain("access denied reading");
    expect(result.attempts).toBe(2);
    expect(result.tmpLeftovers).toEqual([]);
  });

  it("prints the manual bucket grant command after access-denied retries expire", () => {
    const result = runWrapper({ mode: "denied", args: ["apply"] });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      "access denied reading " + SETUP_URI + " after 40 attempts",
    );
    expect(result.stderr).toContain(
      "aws lightsail set-resource-access-for-bucket --bucket-name opencode-lightsail-123456789012 --resource-name opencode-lightsail --access allow --region eu-west-2",
    );
    expect(result.stderr).toContain(
      "then rerun: sudo /opt/opencode/bin/tailscale-setup.sh apply",
    );
    expect(result.attempts).toBe(40);
    expect(result.tmpLeftovers).toEqual([]);
  });

  it("fails on unexpected S3 errors without suggesting a missing upload", () => {
    const result = runWrapper({ mode: "other", args: ["apply"] });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("cannot download " + SETUP_URI);
    expect(result.stderr).toContain("InternalError");
    expect(result.stderr).not.toContain("tailscale setup script missing");
    expect(result.tmpLeftovers).toEqual([]);
  });
});
