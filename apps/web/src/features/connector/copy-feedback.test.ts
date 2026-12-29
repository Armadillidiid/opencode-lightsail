import { describe, expect, it } from "vitest";
import {
  copyButtonLabel,
  copyNoticeMessage,
  copyOutcomeFor,
} from "./copy-feedback.ts";

describe("copy feedback", () => {
  it("shows a notice only for the current command", () => {
    const notice = {
      command: "npx @opencode-bazook/server",
      outcome: "copied",
    } as const;
    expect(copyOutcomeFor(notice, "npx @opencode-bazook/server")).toBe(
      "copied",
    );
    expect(copyOutcomeFor(notice, "bunx @opencode-bazook/server")).toBe(
      undefined,
    );
    expect(copyOutcomeFor(null, "npx @opencode-bazook/server")).toBe(undefined);
  });

  it("presents button labels and copy messages", () => {
    expect(copyButtonLabel(undefined)).toBe("Copy");
    expect(copyButtonLabel("copied")).toBe("Copied");
    expect(copyButtonLabel("failed")).toBe("Retry copy");
    expect(copyNoticeMessage(undefined)).toContain("--port <n>");
    expect(copyNoticeMessage("copied")).toBe("Command copied to clipboard.");
    expect(copyNoticeMessage("failed")).toContain(
      "Couldn't copy automatically",
    );
  });
});
