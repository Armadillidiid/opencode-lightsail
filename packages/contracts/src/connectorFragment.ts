import { Option, Redacted, Result, Schema } from "effect";
import {
  ConnectorCredentials,
  parseConnectorPortString,
  parseConnectorTokenString,
} from "./connectorCredentials.ts";

export const ConnectorFragmentErrorReason = Schema.Literals([
  "missing-fragment",
  "malformed-fragment",
  "invalid-token",
  "invalid-port",
]).annotate({ identifier: "Connector.FragmentErrorReason" });
export type ConnectorFragmentErrorReason =
  typeof ConnectorFragmentErrorReason.Type;

export class ConnectorFragmentError extends Schema.TaggedError<ConnectorFragmentError>()(
  "ConnectorFragmentError",
  {
    reason: ConnectorFragmentErrorReason,
    message: Schema.String,
  },
) {}

const missingFragment = (): ConnectorFragmentError =>
  new ConnectorFragmentError({
    reason: "missing-fragment",
    message: "Connector fragment is missing",
  });

const malformedFragment = (): ConnectorFragmentError =>
  new ConnectorFragmentError({
    reason: "malformed-fragment",
    message: "Connector fragment is malformed",
  });

const invalidTokenFragment = (): ConnectorFragmentError =>
  new ConnectorFragmentError({
    reason: "invalid-token",
    message: "Connector fragment token is invalid",
  });

const invalidPortFragment = (): ConnectorFragmentError =>
  new ConnectorFragmentError({
    reason: "invalid-port",
    message: "Connector fragment port is invalid",
  });

const decodeFragmentValue = (value: string): string | undefined => {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
};

/**
 * Encode validated connector credentials into the URL fragment handoff format
 * shared by the CLI producer and the browser consumer.
 */
export const encodeConnectorFragment = (
  credentials: ConnectorCredentials,
): string => {
  const encoded = Schema.encodeSync(ConnectorCredentials)(credentials);
  return (
    "#token=" +
    encodeURIComponent(encoded.token) +
    "&port=" +
    String(encoded.port)
  );
};

/**
 * Decode the URL fragment handoff format (`#token=<token>&port=<port>`) into
 * validated connector credentials. The fragment is the only handoff channel;
 * query parameters are never read.
 */
export const decodeConnectorFragment = (
  hash: string,
): Result.Result<ConnectorCredentials, ConnectorFragmentError> => {
  if (!hash.startsWith("#")) {
    return Result.fail(missingFragment());
  }
  const raw = hash.slice(1);
  if (raw.length === 0) {
    return Result.fail(missingFragment());
  }

  const segments = raw.split("&");
  if (segments.length !== 2) {
    return Result.fail(malformedFragment());
  }
  const [tokenSegment, portSegment] = segments;
  if (!tokenSegment.startsWith("token=") || !portSegment.startsWith("port=")) {
    return Result.fail(malformedFragment());
  }

  const tokenValue = decodeFragmentValue(tokenSegment.slice("token=".length));
  const portValue = decodeFragmentValue(portSegment.slice("port=".length));
  if (tokenValue === undefined || portValue === undefined) {
    return Result.fail(malformedFragment());
  }

  const token = Option.getOrUndefined(parseConnectorTokenString(tokenValue));
  if (token === undefined) {
    return Result.fail(invalidTokenFragment());
  }

  const port = Option.getOrUndefined(parseConnectorPortString(portValue));
  if (port === undefined) {
    return Result.fail(invalidPortFragment());
  }

  return Result.succeed({ token: Redacted.make(token), port });
};
