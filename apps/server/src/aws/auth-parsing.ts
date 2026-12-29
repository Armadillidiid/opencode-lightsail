import { Result, Schema } from "effect";
import type { AwsCliResult } from "./cli.ts";

export class AwsAuthError extends Schema.TaggedError<AwsAuthError>()(
  "AwsAuthError",
  {
    message: Schema.String,
  },
) {}

export interface AwsCallerIdentity {
  readonly account: string;
  readonly arn: string;
}

export type AwsLoginCommand = "aws login" | "aws sso login";

export interface AwsLoginPlan {
  readonly profile: string | undefined;
  readonly effectiveProfile: string;
  readonly useSso: boolean;
  readonly command: AwsLoginCommand;
  readonly args: ReadonlyArray<string>;
}

const CallerIdentityResponse = Schema.Struct({
  Account: Schema.NonEmptyString,
  Arn: Schema.NonEmptyString,
});

/**
 * Decode an AWS STS get-caller-identity result. Non-zero exits and malformed
 * successful output both return undefined; the caller distinguishes between
 * unauthenticated and unexpected responses.
 */
export const parseCallerIdentity = (
  result: AwsCliResult,
): AwsCallerIdentity | undefined => {
  if (result.exitCode !== 0) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
  const decoded = Schema.decodeUnknownResult(CallerIdentityResponse)(parsed);
  if (Result.isFailure(decoded)) {
    return undefined;
  }
  return {
    account: decoded.success.Account,
    arn: decoded.success.Arn,
  };
};

/** Classify failed CLI output as an AWS CLI that lacks the login command. */
export const isUnsupportedLoginResult = (result: AwsCliResult): boolean => {
  if (result.exitCode === 0) {
    return false;
  }
  const output = (result.stdout + "\n" + result.stderr).toLowerCase();
  return /(invalid choice|unknown command|unknown operation|unrecognized|unknown option)/.test(
    output,
  );
};
