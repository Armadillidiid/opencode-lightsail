import { redactLogText } from "../http/logging.ts";

export const MaxDeploymentEvents = 1000;
export const MaxDeploymentEventMessageBytes = 4096;

const encoder = new TextEncoder();

/** Truncate text to at most maxBytes UTF-8 bytes without splitting code points. */
export const truncateUtf8 = (text: string, maxBytes: number): string => {
  if (encoder.encode(text).length <= maxBytes) {
    return text;
  }
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const charBytes = encoder.encode(char).length;
    if (bytes + charBytes > maxBytes) {
      break;
    }
    bytes += charBytes;
    end += char.length;
  }
  return text.slice(0, end);
};

/**
 * Redact credentials and truncate deployment event messages before they enter
 * the retention-bounded event history.
 */
export const sanitizeDeploymentEventMessage = (message: string): string =>
  truncateUtf8(redactLogText(message), MaxDeploymentEventMessageBytes);
