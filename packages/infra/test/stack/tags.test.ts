import { describe, expect, it } from "vitest";
import packageJson from "../../package.json" with { type: "json" };
import { PROJECT } from "../../lib/config/environment.ts";
import { canonicalTags, VERSION_TAG_KEY } from "../../lib/stack/tags.ts";
import { BAZOOK_VERSION } from "../../lib/version.ts";
import { TEST_DEPLOYMENT_ID } from "../helpers.ts";

describe("canonical stack tags", () => {
  it("derives the version tag key from the project and its value from the infra manifest", () => {
    expect(BAZOOK_VERSION).toBe(packageJson.version);
    expect(VERSION_TAG_KEY).toBe(`${PROJECT}-version`);
    expect(canonicalTags(TEST_DEPLOYMENT_ID)).toEqual([
      { key: "project", value: PROJECT },
      { key: "managed-by", value: "cdk" },
      { key: "deployment", value: TEST_DEPLOYMENT_ID },
      { key: `${PROJECT}-version`, value: packageJson.version },
    ]);
  });
});
