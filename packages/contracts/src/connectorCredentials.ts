import { Option, Redacted, Result, Schema, SchemaGetter } from "effect";

/** Loopback address the Local connector binds to. Never bind to a non-loopback interface. */
export const ConnectorHost = "127.0.0.1";

/** Default Local connector port when PORT is unset. */
export const DefaultConnectorPort = 48456;

/** Default hosted frontend origin for local development when CONNECTOR_WEB_ORIGIN is unset. */
export const DefaultWebOrigin = "http://localhost:3000";

/**
 * Explicit local development web origins. These are fixed, not inferred from
 * arbitrary localhost ports.
 */
export const DevWebOrigins: ReadonlyArray<string> = [
  DefaultWebOrigin,
  "http://127.0.0.1:3000",
];

/** Loopback HTTP origin for the Local connector, without a port. */
export const ConnectorOrigin = `http://${ConnectorHost}`;

/** CSP connect-src source for the loopback Local connector. */
export const LoopbackConnectorConnectSource = `${ConnectorOrigin}:*`;

const TokenPattern = /^[A-Za-z0-9_-]{1,1024}$/;
const PortStringPattern = /^[1-9][0-9]{0,4}$/;

export const ConnectorTokenSchema = Schema.String.check(
  Schema.isPattern(TokenPattern),
);

export const ConnectorPortSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 65535 }),
);

/** Canonical decimal port string from the handoff fragment. */
export const ConnectorPortStringSchema = Schema.String.check(
  Schema.isPattern(PortStringPattern),
).pipe(
  Schema.decodeTo(ConnectorPortSchema, {
    decode: SchemaGetter.transform((value) => Number(value)),
    encode: SchemaGetter.transform((value) => String(value)),
  }),
);

export const ConnectorCredentialsSchema = Schema.Struct({
  token: Schema.RedactedFromValue(ConnectorTokenSchema),
  port: ConnectorPortSchema,
});

export type ConnectorCredentials = typeof ConnectorCredentialsSchema.Type;

export const isValidConnectorToken = (value: string): boolean =>
  Schema.is(ConnectorTokenSchema)(value);

export const isValidConnectorPort = (value: number): boolean =>
  Schema.is(ConnectorPortSchema)(value);

export class InvalidConnectorCredentials extends Schema.TaggedError<InvalidConnectorCredentials>()(
  "InvalidConnectorCredentials",
  {
    message: Schema.String,
  },
) {}

export type ConnectorFragmentErrorReason =
  | "missing-fragment"
  | "malformed-fragment"
  | "invalid-token"
  | "invalid-port";

export class ConnectorFragmentError extends Schema.TaggedError<ConnectorFragmentError>()(
  "ConnectorFragmentError",
  {
    reason: Schema.Literals([
      "missing-fragment",
      "malformed-fragment",
      "invalid-token",
      "invalid-port",
    ]),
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
  const encoded = Schema.encodeSync(ConnectorCredentialsSchema)(credentials);
  return (
    "#token=" +
    encodeURIComponent(encoded.token) +
    "&port=" +
    String(encoded.port)
  );
};

/**
 * Decode the URL fragment handoff format into validated connector credentials.
 * The fragment is the only handoff channel; query parameters are never read.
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
  if (segments.length > 2) {
    return Result.fail(malformedFragment());
  }

  let tokenValue: string | undefined;
  let portValue: string | undefined;
  const seen = new Set<string>();

  for (const segment of segments) {
    const separator = segment.indexOf("=");
    if (separator <= 0) {
      return Result.fail(malformedFragment());
    }
    const key = segment.slice(0, separator);
    if (key !== "token" && key !== "port") {
      return Result.fail(malformedFragment());
    }
    if (seen.has(key)) {
      return Result.fail(malformedFragment());
    }
    seen.add(key);

    const decoded = decodeFragmentValue(segment.slice(separator + 1));
    if (decoded === undefined) {
      return Result.fail(malformedFragment());
    }
    if (key === "token") {
      tokenValue = decoded;
    } else {
      portValue = decoded;
    }
  }

  if (tokenValue === undefined || portValue === undefined) {
    return Result.fail(malformedFragment());
  }

  const token = Option.getOrUndefined(
    Schema.decodeUnknownOption(ConnectorTokenSchema)(tokenValue),
  );
  if (token === undefined) {
    return Result.fail(invalidTokenFragment());
  }

  const port = Option.getOrUndefined(
    Schema.decodeUnknownOption(ConnectorPortStringSchema)(portValue),
  );
  if (port === undefined) {
    return Result.fail(invalidPortFragment());
  }

  return Result.succeed({ token: Redacted.make(token), port });
};
