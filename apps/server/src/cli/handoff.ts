import { encodeConnectorFragment } from "@opencode-bazook/contracts";
import { Redacted } from "effect";

/**
 * Build the browser handoff URL with token and port in the fragment only.
 * The query string stays empty and the token never reaches the server.
 */
export const buildHandoffUrl = (
  webOrigin: string,
  token: string,
  port: number,
): string => {
  const url = new URL("/connect", webOrigin);
  url.hash = encodeConnectorFragment({
    token: Redacted.make(token),
    port,
  });
  return url.toString();
};

export const formatHandoffOutput = (
  webOrigin: string,
  token: string,
  port: number,
): string =>
  [
    "Connect URL: " + buildHandoffUrl(webOrigin, token, port),
    "Manual token: " + token,
    "",
  ].join("\n");
