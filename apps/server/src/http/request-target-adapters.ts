import { toIncomingMessage } from "@effect/platform-node/NodeHttpServerRequest";
import type { RawRequestTargetReader } from "./request-target.ts";

/**
 * Node HTTP server adapter: Node retains the unnormalized request target,
 * including absolute-form and malformed targets, on the IncomingMessage.
 */
export const nodeRawRequestTarget: RawRequestTargetReader = (request) => {
  const incoming = toIncomingMessage(request);
  return incoming.url ?? "";
};

/**
 * Web Request adapter: Effect's web server request normalizes the target to
 * the origin-form path and query stored on request.url.
 */
export const webRawRequestTarget: RawRequestTargetReader = (request) =>
  request.url;
