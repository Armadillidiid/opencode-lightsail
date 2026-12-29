import type { CopyOutcome } from "./clipboard.ts";
import { defaultConnectorPort } from "./commands.ts";

export const CopyNoticeResetMs = 2400;

export interface CopyNotice {
  readonly command: string;
  readonly outcome: CopyOutcome;
}

export const copyOutcomeFor = (
  notice: CopyNotice | null,
  command: string,
): CopyOutcome | undefined =>
  notice !== null && notice.command === command ? notice.outcome : undefined;

export const copyButtonLabel = (outcome: CopyOutcome | undefined): string =>
  outcome === "copied"
    ? "Copied"
    : outcome === "failed"
      ? "Retry copy"
      : "Copy";

export const copyNoticeMessage = (outcome: CopyOutcome | undefined): string => {
  switch (outcome) {
    case "copied":
      return "Command copied to clipboard.";
    case "failed":
      return "Couldn't copy automatically. Select the command and copy it manually.";
    case undefined:
      return `Pass --port <n> to listen somewhere other than ${defaultConnectorPort}.`;
  }
};
