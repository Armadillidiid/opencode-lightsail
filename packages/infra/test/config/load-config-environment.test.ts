import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../lib/config/load-config.ts";
import { TEST_BUCKET_NAME, TEST_DEPLOYMENT_ID } from "../helpers.ts";

const reader = (values: Record<string, unknown>) => (key: string) =>
  values[key];

const snapshotEnv = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

describe("loadConfig explicit environment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the injected environment without requiring or mutating process.env", () => {
    vi.stubEnv("CDK_DEFAULT_ACCOUNT", "111111111111");
    vi.stubEnv("CDK_DEFAULT_REGION", "eu-west-1");
    const before = snapshotEnv();

    const config = loadConfig(reader({ deploymentId: TEST_DEPLOYMENT_ID }), {
      CDK_DEFAULT_ACCOUNT: "987654321098",
      CDK_DEFAULT_REGION: "us-east-1",
    });

    expect(config.region).toBe("us-east-1");
    expect(config.bucketName).toBe(TEST_BUCKET_NAME);
    expect(snapshotEnv()).toEqual(before);
  });
});
