import { assert, describe, it } from "@effect/vitest";
import {
  isUnsupportedLoginResult,
  parseCallerIdentity,
  type AwsCallerIdentity,
} from "../src/aws/auth-parsing.ts";
import type { AwsCliResult } from "../src/aws/cli.ts";

const cliResult = (overrides: Partial<AwsCliResult>): AwsCliResult => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
  ...overrides,
});

describe("AWS auth parsing", () => {
  it("decodes the account and arn from caller identity output", () => {
    const identity = parseCallerIdentity(
      cliResult({
        stdout: JSON.stringify({
          UserId: "AIDEXAMPLE",
          Account: "123456789012",
          Arn: "arn:aws:iam::123456789012:user/operator",
        }),
      }),
    );
    const expected: AwsCallerIdentity = {
      account: "123456789012",
      arn: "arn:aws:iam::123456789012:user/operator",
    };
    assert.deepStrictEqual(identity, expected);
  });

  it("returns undefined for unauthenticated, malformed, and incomplete results", () => {
    assert.strictEqual(
      parseCallerIdentity(
        cliResult({
          exitCode: 255,
          stderr: "An error occurred (ExpiredToken)",
        }),
      ),
      undefined,
    );
    assert.strictEqual(
      parseCallerIdentity(cliResult({ stdout: "not-json" })),
      undefined,
    );
    assert.strictEqual(
      parseCallerIdentity(cliResult({ stdout: "{}" })),
      undefined,
    );
    assert.strictEqual(
      parseCallerIdentity(
        cliResult({
          stdout: JSON.stringify({ Account: "", Arn: "arn:aws:iam::1:user/x" }),
        }),
      ),
      undefined,
    );
  });

  it("classifies unsupported login command output for failed runs only", () => {
    const failedWith = (stderr: string): AwsCliResult => ({
      exitCode: 252,
      stdout: "",
      stderr,
    });
    for (const stderr of [
      "aws: error: argument operation: Invalid choice: 'login'",
      "aws: error: Unknown command: login",
      "Unknown operation: login",
      "unrecognized option '--profile'",
      "Unknown option: --profile",
    ]) {
      assert.strictEqual(isUnsupportedLoginResult(failedWith(stderr)), true);
    }
    assert.strictEqual(
      isUnsupportedLoginResult(failedWith("An error occurred (ExpiredToken)")),
      false,
    );
    assert.strictEqual(
      isUnsupportedLoginResult(
        cliResult({ exitCode: 0, stdout: "Invalid choice" }),
      ),
      false,
    );
  });
});
