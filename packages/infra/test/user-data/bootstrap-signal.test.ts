import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  renderFixture,
  renderStubFixture,
  TEST_STACK_NAME,
} from "../helpers.ts";

const tempRoots: string[] = [];
afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const FAKE_CURL = `#!/bin/bash
set -euo pipefail
for arg in "$@"; do
  case "$arg" in
    *"/latest/api/token")
      printf '%s\n' "imds-token"
      exit 0
      ;;
    *"/latest/meta-data/instance-id")
      printf '%s\n' "i-0123456789abcdef0"
      exit 0
      ;;
  esac
done
echo "unexpected curl invocation: $*" >&2
exit 99
`;

const FAKE_SYSTEMCTL = `#!/bin/bash
set -euo pipefail
exit 0
`;

const FAKE_SLEEP = `#!/bin/bash
set -euo pipefail
exit 0
`;

const FAKE_AWS = `#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >> "\${FAKE_AWS_LOG}"
case "\${1:-}" in
  --version)
    printf '%s\n' "aws-cli/2.15.0 Python/3.12.0 Linux/6.0 exe/x86_64"
    exit 0
    ;;
  cloudformation)
    case "\${2:-}" in
      list-stack-resources)
        printf '%s\n' "InstanceLogicalId"
        exit 0
        ;;
      signal-resource)
        printf '%s\n' "$*" >> "\${FAKE_AWS_SIGNAL_LOG}"
        exit 0
        ;;
    esac
    ;;
  s3)
    case "\${2:-}" in
      cp)
        case "\${FAKE_AWS_MODE:-ok}" in
          download-fail)
            echo "download denied" >&2
            exit 1
            ;;
          checksum-mismatch)
            printf '%s' "corrupted" > "\${4}"
            exit 0
            ;;
          ok)
            printf '%s' "ok" > "\${4}"
            exit 0
            ;;
        esac
        ;;
    esac
    ;;
esac
echo "unexpected aws invocation: $*" >&2
exit 99
`;

const writeExecutable = (path: string, content: string): void => {
  writeFileSync(path, content, { mode: 0o755 });
  chmodSync(path, 0o755);
};

const createShellEnv = () => {
  mkdirSync("/tmp/opencode", { recursive: true });
  const root = mkdtempSync(join("/tmp/opencode", "bootstrap-signal-"));
  tempRoots.push(root);
  const binDir = join(root, "bin");
  mkdirSync(binDir);
  writeExecutable(join(binDir, "curl"), FAKE_CURL);
  writeExecutable(join(binDir, "aws"), FAKE_AWS);
  writeExecutable(join(binDir, "systemctl"), FAKE_SYSTEMCTL);
  writeExecutable(join(binDir, "sleep"), FAKE_SLEEP);
  const awsLog = join(root, "aws.log");
  const signalLog = join(root, "signals.log");
  return {
    root,
    binDir,
    awsLog,
    signalLog,
    readAwsLog: () => readFileSync(awsLog, "utf8"),
    readSignals: () => {
      try {
        return readFileSync(signalLog, "utf8");
      } catch {
        return "";
      }
    },
  };
};

const extractSignalFragment = (script: string): string => {
  const startMarker = "# CloudFormation creation-policy signaling.";
  const start = script.indexOf(startMarker);
  if (start < 0) {
    throw new Error("signal fragment start marker not found");
  }
  const endMarker =
    "bootstrap_signal_install_trap() { trap 'bootstrap_signal_on_exit' EXIT; }";
  const end = script.indexOf(endMarker, start);
  if (end < 0) {
    throw new Error("signal fragment end marker not found");
  }
  return script.slice(start, end + endMarker.length) + "\n";
};

const runBash = (
  scriptPath: string,
  env: Record<string, string>,
  args: ReadonlyArray<string> = [],
) => {
  const result = spawnSync("bash", [scriptPath, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${env.FAKE_BIN}:/usr/bin:/bin`,
      ...env,
    },
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: result.stdout + result.stderr,
  };
};

const expectNoSecrets = (text: string): void => {
  expect(text).not.toMatch(/OPENCODE_PASSWORD=/);
  expect(text).not.toContain("AWS_SECRET_ACCESS_KEY");
  expect(text).not.toContain("AWS_ACCESS_KEY_ID");
  expect(text).not.toContain("tskey-auth");
  expect(text).not.toContain("generated-password");
};

const signalHarness = (
  shell: ReturnType<typeof createShellEnv>,
  body: string,
): string => {
  const fragment = extractSignalFragment(renderFixture());
  const scriptPath = join(shell.root, "harness.sh");
  writeFileSync(
    scriptPath,
    `#!/bin/bash
set -euo pipefail
${fragment}
${body}
`,
    { mode: 0o755 },
  );
  chmodSync(scriptPath, 0o755);
  return scriptPath;
};

const assertSuccessfulSignal = (signals: string): void => {
  const lines = signals.trim().split("\n").filter(Boolean);
  expect(lines).toHaveLength(1);
  const [line] = lines;
  expect(line).toContain("cloudformation signal-resource");
  expect(line).toContain(`--stack-name ${TEST_STACK_NAME}`);
  expect(line).toContain("--logical-resource-id InstanceLogicalId");
  expect(line).toContain("--unique-id i-0123456789abcdef0");
  expect(line).toContain("--status SUCCESS");
  expect(line).toContain("--region eu-west-2");
};

describe("CloudFormation bootstrap signal shell behavior", () => {
  it("signals SUCCESS with stack, region, logical id, unique id, and a single signal on exit 0", () => {
    const shell = createShellEnv();
    const script = signalHarness(
      shell,
      "bootstrap_signal_install_trap\nexit 0\n",
    );
    const result = runBash(script, {
      FAKE_BIN: shell.binDir,
      FAKE_AWS_LOG: shell.awsLog,
      FAKE_AWS_SIGNAL_LOG: shell.signalLog,
    });
    expect(result.status).toBe(0);
    assertSuccessfulSignal(shell.readSignals());
    expect(shell.readAwsLog()).toContain(
      `cloudformation list-stack-resources --stack-name ${TEST_STACK_NAME} --region eu-west-2`,
    );
    expectNoSecrets(result.output + shell.readAwsLog() + shell.readSignals());
  });

  it("signals FAILURE on non-zero exit and preserves the exit code", () => {
    const shell = createShellEnv();
    const script = signalHarness(
      shell,
      "bootstrap_signal_install_trap\nexit 7\n",
    );
    const result = runBash(script, {
      FAKE_BIN: shell.binDir,
      FAKE_AWS_LOG: shell.awsLog,
      FAKE_AWS_SIGNAL_LOG: shell.signalLog,
    });
    expect(result.status).toBe(7);
    const signals = shell.readSignals();
    const lines = signals.trim().split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toContain("--status FAILURE");
    expect(line).toContain(`--stack-name ${TEST_STACK_NAME}`);
    expect(line).toContain("--unique-id i-0123456789abcdef0");
    expect(line).toContain("--region eu-west-2");
    expectNoSecrets(result.output + shell.readAwsLog() + signals);
  });

  it("sends at most one signal across repeated calls (idempotence guard)", () => {
    const shell = createShellEnv();
    const script = signalHarness(
      shell,
      [
        "bootstrap_signal_resource SUCCESS",
        "bootstrap_signal_resource FAILURE",
        "bootstrap_signal_resource SUCCESS",
        "bootstrap_signal_resource FAILURE",
        "exit 0",
      ].join("\n") + "\n",
    );
    const result = runBash(script, {
      FAKE_BIN: shell.binDir,
      FAKE_AWS_LOG: shell.awsLog,
      FAKE_AWS_SIGNAL_LOG: shell.signalLog,
    });
    expect(result.status).toBe(0);
    assertSuccessfulSignal(shell.readSignals());
  });

  it("signals FAILURE once when the user-data stub cannot download the bootstrap asset", () => {
    const shell = createShellEnv();
    const bootstrapPath = join(shell.root, "opencode-bootstrap.sh");
    const userDataLog = join(shell.root, "opencode-user-data.log");
    const rendered = renderStubFixture()
      .replaceAll("/var/log/opencode-user-data.log", userDataLog)
      .replaceAll("/usr/local/sbin/opencode-bootstrap.sh", bootstrapPath);
    const scriptPath = join(shell.root, "user-data.sh");
    writeExecutable(scriptPath, rendered);
    const result = runBash(scriptPath, {
      FAKE_BIN: shell.binDir,
      FAKE_AWS_LOG: shell.awsLog,
      FAKE_AWS_SIGNAL_LOG: shell.signalLog,
      FAKE_AWS_MODE: "download-fail",
    });
    expect(result.status).toBe(1);
    const signals = shell.readSignals();
    const lines = signals.trim().split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toContain("cloudformation signal-resource");
    expect(line).toContain("--status FAILURE");
    expect(line).toContain(`--stack-name ${TEST_STACK_NAME}`);
    expect(line).toContain("--region eu-west-2");
    expect(line).toContain("--unique-id i-0123456789abcdef0");
    const log = readFileSync(userDataLog, "utf8");
    expect(result.output + log).toContain("failed to download bootstrap asset");
    expectNoSecrets(result.output + log + shell.readAwsLog() + signals);
  });

  it("signals FAILURE once when the user-data stub rejects a checksum mismatch", () => {
    const shell = createShellEnv();
    const bootstrapPath = join(shell.root, "opencode-bootstrap.sh");
    const userDataLog = join(shell.root, "opencode-user-data.log");
    const rendered = renderStubFixture()
      .replaceAll("/var/log/opencode-user-data.log", userDataLog)
      .replaceAll("/usr/local/sbin/opencode-bootstrap.sh", bootstrapPath);
    const scriptPath = join(shell.root, "user-data.sh");
    writeExecutable(scriptPath, rendered);
    const result = runBash(scriptPath, {
      FAKE_BIN: shell.binDir,
      FAKE_AWS_LOG: shell.awsLog,
      FAKE_AWS_SIGNAL_LOG: shell.signalLog,
      FAKE_AWS_MODE: "checksum-mismatch",
    });
    expect(result.status).toBe(1);
    const signals = shell.readSignals();
    const lines = signals.trim().split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toContain("--status FAILURE");
    expect(line).toContain(`--stack-name ${TEST_STACK_NAME}`);
    expect(line).toContain("--region eu-west-2");
    expect(line).toContain("--unique-id i-0123456789abcdef0");
    const log = readFileSync(userDataLog, "utf8");
    expect(result.output + log).toContain("bootstrap asset checksum mismatch");
    expectNoSecrets(result.output + log + shell.readAwsLog() + signals);
  });
});
