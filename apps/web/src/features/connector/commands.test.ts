import { Result } from "effect";
import { describe, expect, it } from "vitest";
import {
  buildConnectorCommand,
  isPackageManagerId,
  packageManagerOptions,
  parseConnectorPortInput,
  parseConnectorTokenInput,
} from "./commands.ts";

describe("package manager commands", () => {
  it("generates the exact command for all six package managers", () => {
    expect(buildConnectorCommand("npm")).toBe("npx @opencode-bazook/server");
    expect(buildConnectorCommand("pnpm")).toBe(
      "pnpm dlx @opencode-bazook/server",
    );
    expect(buildConnectorCommand("yarn")).toBe(
      "yarn dlx @opencode-bazook/server",
    );
    expect(buildConnectorCommand("bun")).toBe("bunx @opencode-bazook/server");
    expect(buildConnectorCommand("nub")).toBe("nubx @opencode-bazook/server");
    expect(buildConnectorCommand("vp")).toBe("vp dlx @opencode-bazook/server");
  });

  it("lists exactly the supported package managers", () => {
    expect(packageManagerOptions.map((option) => option.id)).toEqual([
      "npm",
      "pnpm",
      "yarn",
      "bun",
      "nub",
      "vp",
    ]);
    expect(isPackageManagerId("bun")).toBe(true);
    expect(isPackageManagerId("other")).toBe(false);
    expect(isPackageManagerId(null)).toBe(false);
  });

  it("omits --port for the default port and appends it otherwise", () => {
    expect(buildConnectorCommand("pnpm", 48456)).toBe(
      "pnpm dlx @opencode-bazook/server",
    );
    expect(buildConnectorCommand("npm", 48457)).toBe(
      "npx @opencode-bazook/server --port 48457",
    );
    expect(buildConnectorCommand("vp", 1)).toBe(
      "vp dlx @opencode-bazook/server --port 1",
    );
    expect(buildConnectorCommand("bun", 65535)).toBe(
      "bunx @opencode-bazook/server --port 65535",
    );
  });
});

describe("parseConnectorPortInput", () => {
  it("accepts ports 1 through 65535 and trims surrounding whitespace", () => {
    for (const [value, port] of [
      ["1", 1],
      ["48456", 48456],
      [" 65535 ", 65535],
    ] as const) {
      const result = parseConnectorPortInput(value);
      expect(Result.isSuccess(result)).toBe(true);
      if (Result.isSuccess(result)) {
        expect(result.success).toBe(port);
      }
    }
  });

  it("rejects empty, non-numeric, out-of-range, and non-canonical input", () => {
    for (const value of [
      "",
      "   ",
      "0",
      "00",
      "080",
      "048456",
      "65536",
      "999999",
      "-1",
      "12.5",
      "abc",
      "12e3",
    ]) {
      const result = parseConnectorPortInput(value);
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure.message).toContain("1 and 65535");
      }
    }
  });
});

describe("parseConnectorTokenInput", () => {
  it("accepts a valid token and trims surrounding whitespace", () => {
    expect(parseConnectorTokenInput("  " + "A".repeat(43) + "  ")).toEqual({
      ok: true,
      token: "A".repeat(43),
    });
  });

  it("rejects empty and non-token input", () => {
    for (const value of ["", "   ", "bad token value", "bad/token"]) {
      const result = parseConnectorTokenInput(value);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toBe("Connector token format is invalid");
      }
    }
  });
});
