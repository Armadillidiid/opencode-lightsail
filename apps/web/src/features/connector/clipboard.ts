export type CopyOutcome = "copied" | "failed";

/**
 * Copy text with the async Clipboard API and fall back to a temporary
 * textarea when the Clipboard API is unavailable or denied.
 */
export const copyTextToClipboard = async (
  text: string,
): Promise<CopyOutcome> => {
  try {
    const clipboard =
      typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard !== undefined && typeof clipboard.writeText === "function") {
      await clipboard.writeText(text);
      return "copied";
    }
  } catch {
    // Permission or insecure-context failure; try the legacy fallback.
  }
  try {
    if (typeof document === "undefined") {
      return "failed";
    }
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    // Legacy fallback for browsers where Clipboard API permission is denied.
    // oxlint-disable-next-line typescript/no-deprecated
    const copied = document.execCommand("copy");
    textarea.remove();
    return copied ? "copied" : "failed";
  } catch {
    return "failed";
  }
};
