import { assert, describe, it } from "@effect/vitest";
import {
  callerIdentityCommandFailureMessage,
  loadProfilesFailureMessage,
  loginCommandFailureMessage,
  loginFailedMessage,
  missingCliMessage,
  missingProfileMessage,
  nonInteractiveLoginMessage,
  profileLabel,
  stillUnauthenticatedMessage,
  unexpectedCallerIdentityMessage,
  unsupportedLoginMessage,
} from "../src/aws/auth-messages.ts";

describe("AWS auth messages", () => {
  it("formats profile labels and CLI guidance", () => {
    assert.strictEqual(profileLabel(undefined), "the default credential chain");
    assert.strictEqual(profileLabel("dev"), 'profile "dev"');
    assert.include(missingCliMessage, "Install AWS CLI v2");
    assert.strictEqual(
      unsupportedLoginMessage("aws sso login"),
      'The installed AWS CLI does not support "aws sso login". Upgrade to a recent AWS CLI v2 release and retry.',
    );
    assert.strictEqual(
      unexpectedCallerIdentityMessage,
      "AWS STS returned an unexpected caller identity response.",
    );
  });

  it("builds non-interactive login guidance for default chain and profiles", () => {
    assert.strictEqual(
      nonInteractiveLoginMessage(undefined, false, "default"),
      'AWS authentication failed for the default credential chain and no interactive terminal is available to run "aws login". Configure AWS credentials or run "aws login" in an interactive terminal, then retry.',
    );
    assert.strictEqual(
      nonInteractiveLoginMessage("dev", false, "dev"),
      'AWS authentication failed for profile "dev" and no interactive terminal is available to run "aws login". Run "aws login --profile dev" in an interactive terminal, then retry.',
    );
    assert.strictEqual(
      nonInteractiveLoginMessage(undefined, true, "corp"),
      'AWS authentication failed for the default credential chain and no interactive terminal is available to run "aws sso login". Configure AWS credentials or run "aws sso login --profile corp" in an interactive terminal, then retry.',
    );
    assert.strictEqual(
      nonInteractiveLoginMessage("corp", true, "corp"),
      'AWS authentication failed for profile "corp" and no interactive terminal is available to run "aws sso login". Run "aws sso login --profile corp" in an interactive terminal, then retry.',
    );
  });

  it("formats login and caller identity error details", () => {
    assert.strictEqual(
      callerIdentityCommandFailureMessage("spawn aws ENOENT"),
      "Failed to run the AWS CLI while checking authentication: spawn aws ENOENT",
    );
    assert.strictEqual(
      loadProfilesFailureMessage("permission denied"),
      "Failed to load AWS config or credentials files: permission denied",
    );
    assert.strictEqual(
      missingProfileMessage("missing"),
      'AWS profile "missing" was not found in the AWS config or credentials files. Configure the profile, choose another with --profile, or omit --profile to use the default credential chain.',
    );
    assert.strictEqual(
      loginCommandFailureMessage("aws login", "exit 1"),
      "Failed to run the AWS CLI during aws login: exit 1",
    );
    assert.strictEqual(
      loginFailedMessage("aws login", "dev", 255),
      'aws login failed for profile "dev" (exit code 255). Resolve the AWS login error above, then retry.',
    );
    assert.strictEqual(
      loginFailedMessage("aws sso login", undefined, 1),
      "aws sso login failed for the default credential chain (exit code 1). Resolve the AWS login error above, then retry.",
    );
    assert.strictEqual(
      stillUnauthenticatedMessage("aws login", "dev"),
      'AWS authentication still failed after "aws login" for profile "dev". Retry the login flow or check your AWS configuration.',
    );
    assert.strictEqual(
      stillUnauthenticatedMessage("aws sso login", undefined),
      'AWS authentication still failed after "aws sso login" for the default credential chain. Retry the login flow or check your AWS configuration.',
    );
  });
});
