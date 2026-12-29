import { useEffect, useRef, useState } from "react";
import { copyTextToClipboard, type CopyOutcome } from "./clipboard.ts";

const CopyFeedbackResetMs = 2400;

interface CopyNotice {
  readonly command: string;
  readonly outcome: CopyOutcome;
}

export interface CopyFeedback {
  readonly outcome: CopyOutcome | undefined;
  readonly copy: () => Promise<void>;
}

export function useCopyFeedback(command: string): CopyFeedback {
  const [notice, setNotice] = useState<CopyNotice | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current !== null) {
        clearTimeout(resetTimer.current);
      }
    },
    [],
  );

  const copy = async () => {
    const outcome = await copyTextToClipboard(command);
    setNotice({ command, outcome });
    if (resetTimer.current !== null) {
      clearTimeout(resetTimer.current);
    }
    resetTimer.current = setTimeout(() => {
      setNotice(null);
    }, CopyFeedbackResetMs);
  };

  const outcome =
    notice !== null && notice.command === command ? notice.outcome : undefined;

  return { outcome, copy };
}
