import { assert, describe, it } from "@effect/vitest";
import { Result } from "effect";
import {
  decideAwsLoginPlan,
  loginArgs,
  type DecideAwsLoginPlanOptions,
} from "../src/aws/auth-plan.ts";
import { AwsAuthError, type AwsLoginPlan } from "../src/aws/auth-parsing.ts";
import type { AwsProfiles } from "../src/aws/profile.ts";

const decide = (
  options: Omit<DecideAwsLoginPlanOptions, "profiles"> & {
    readonly profiles: AwsProfiles;
  },
): Result.Result<AwsLoginPlan, AwsAuthError> => decideAwsLoginPlan(options);

const expectPlan = (
  decision: Result.Result<AwsLoginPlan, AwsAuthError>,
): AwsLoginPlan => {
  if (Result.isFailure(decision)) {
    assert.fail(decision.failure.message);
  }
  return decision.success;
};

const expectPlanFailure = (
  decision: Result.Result<AwsLoginPlan, AwsAuthError>,
  check: (error: AwsAuthError) => void,
): void => {
  assert.strictEqual(Result.isFailure(decision), true);
  if (Result.isFailure(decision)) {
    assert.instanceOf(decision.failure, AwsAuthError);
    check(decision.failure);
  }
};

describe("AWS login plan", () => {
  it("builds login arguments for each login mode and profile source", () => {
    assert.deepStrictEqual(loginArgs(undefined, "default", false), ["login"]);
    assert.deepStrictEqual(loginArgs("dev", "dev", false), [
      "login",
      "--profile",
      "dev",
    ]);
    assert.deepStrictEqual(loginArgs(undefined, "corp", true), [
      "sso",
      "login",
      "--profile",
      "corp",
    ]);
    assert.deepStrictEqual(loginArgs("corp", "corp", true), [
      "sso",
      "login",
      "--profile",
      "corp",
    ]);
  });

  it("resolves a login plan without running login", () => {
    const decision = decide({
      profile: "dev",
      interactive: true,
      env: {},
      profiles: { dev: { region: "eu-west-2" } },
    });
    assert.deepStrictEqual(expectPlan(decision), {
      profile: "dev",
      effectiveProfile: "dev",
      useSso: false,
      command: "aws login",
      args: ["login", "--profile", "dev"],
    });
  });

  it("resolves an SSO login plan for an explicit profile", () => {
    const decision = decide({
      profile: "corp",
      interactive: true,
      env: {},
      profiles: {
        corp: { sso_start_url: "https://example.awsapps.com/start" },
      },
    });
    const plan = expectPlan(decision);
    assert.strictEqual(plan.useSso, true);
    assert.strictEqual(plan.command, "aws sso login");
    assert.deepStrictEqual(plan.args, ["sso", "login", "--profile", "corp"]);
  });

  it("resolves a default-chain SSO plan from AWS_PROFILE", () => {
    const decision = decide({
      interactive: true,
      env: { AWS_PROFILE: "corp" },
      profiles: { corp: { sso_region: "eu-west-2" } },
    });
    const plan = expectPlan(decision);
    assert.strictEqual(plan.profile, undefined);
    assert.strictEqual(plan.effectiveProfile, "corp");
    assert.strictEqual(plan.useSso, true);
    assert.strictEqual(plan.command, "aws sso login");
    assert.deepStrictEqual(plan.args, ["sso", "login", "--profile", "corp"]);
  });

  it("resolves an interactive default-chain login plan without --profile", () => {
    const decision = decide({
      interactive: true,
      env: {},
      profiles: {},
    });
    const plan = expectPlan(decision);
    assert.strictEqual(plan.profile, undefined);
    assert.strictEqual(plan.effectiveProfile, "default");
    assert.strictEqual(plan.command, "aws login");
    assert.deepStrictEqual(plan.args, ["login"]);
  });

  it("rejects a missing explicit profile during planning", () => {
    const decision = decide({
      profile: "missing",
      interactive: true,
      env: {},
      profiles: { other: { region: "eu-west-2" } },
    });
    expectPlanFailure(decision, (error) => {
      assert.include(error.message, 'profile "missing"');
      assert.include(error.message, "not found");
      assert.include(error.message, "AWS config or credentials");
    });
  });

  it("rejects non-interactive login during planning with guidance", () => {
    const decision = decide({
      profile: "dev",
      interactive: false,
      env: {},
      profiles: { dev: { region: "eu-west-2" } },
    });
    expectPlanFailure(decision, (error) => {
      assert.include(error.message, 'profile "dev"');
      assert.include(error.message, "interactive");
      assert.include(error.message, "aws login --profile dev");
    });
  });

  it("rejects non-interactive default-chain login with guidance", () => {
    const decision = decide({
      interactive: false,
      env: {},
      profiles: {},
    });
    expectPlanFailure(decision, (error) => {
      assert.include(error.message, "default credential chain");
      assert.include(error.message, "interactive");
      assert.include(error.message, "aws login");
    });
  });

  it("suggests aws sso login when non-interactive for explicit and default-chain SSO profiles", () => {
    const explicit = decide({
      profile: "corp",
      interactive: false,
      env: {},
      profiles: {
        corp: { sso_start_url: "https://example.awsapps.com/start" },
      },
    });
    expectPlanFailure(explicit, (error) => {
      assert.include(error.message, 'profile "corp"');
      assert.include(error.message, "interactive");
      assert.include(error.message, "aws sso login --profile corp");
      assert.notInclude(error.message, "aws login");
    });

    const defaultChain = decide({
      interactive: false,
      env: { AWS_PROFILE: "corp" },
      profiles: { corp: { sso_region: "eu-west-2" } },
    });
    expectPlanFailure(defaultChain, (error) => {
      assert.include(error.message, "default credential chain");
      assert.include(error.message, "aws sso login --profile corp");
      assert.notInclude(error.message, "aws login");
    });
  });

  it("resolves SSO plans for IAM Identity Center sessions and env-selected profiles", () => {
    const sessionPlan = expectPlan(
      decide({
        profile: "corp",
        interactive: true,
        env: {},
        profiles: {
          corp: { sso_session: "work" },
          "sso-session.work": {
            sso_start_url: "https://example.awsapps.com/start",
          },
        },
      }),
    );
    assert.deepStrictEqual(sessionPlan.args, [
      "sso",
      "login",
      "--profile",
      "corp",
    ]);

    const defaultProfilePlan = expectPlan(
      decide({
        interactive: true,
        env: { AWS_DEFAULT_PROFILE: "corp" },
        profiles: {
          corp: { sso_start_url: "https://example.awsapps.com/start" },
        },
      }),
    );
    assert.deepStrictEqual(defaultProfilePlan.args, [
      "sso",
      "login",
      "--profile",
      "corp",
    ]);

    const defaultSectionPlan = expectPlan(
      decide({
        interactive: true,
        env: {},
        profiles: {
          default: { sso_account_id: "123456789012" },
        },
      }),
    );
    assert.deepStrictEqual(defaultSectionPlan.args, [
      "sso",
      "login",
      "--profile",
      "default",
    ]);
  });
});
