import { useEffect, useRef, useState } from "react";
import { copyTextToClipboard } from "./clipboard.ts";
import {
  CopyNoticeResetMs,
  copyOutcomeFor,
  type CopyNotice,
} from "./copy-feedback.ts";

export function useCommandCopy(command: string) {
  const [copyNotice, setCopyNotice] = useState<CopyNotice | null>(null);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyResetTimer.current !== null) {
        clearTimeout(copyResetTimer.current);
      }
    },
    [],
  );

  const copy = async () => {
    const outcome = await copyTextToClipboard(command);
    setCopyNotice({ command, outcome });
    if (copyResetTimer.current !== null) {
      clearTimeout(copyResetTimer.current);
    }
    copyResetTimer.current = setTimeout(() => {
      setCopyNotice(null);
    }, CopyNoticeResetMs);
  };

  return {
    copyOutcome: copyOutcomeFor(copyNotice, command),
    copy,
  };
}
