import { Option, Redacted, Result, Schema, SchemaGetter } from "effect";

/** Loopback address the Local connector binds to. Never bind to a non-loopback interface. */
export const ConnectorHost = "127.0.0.1";

/** Default Local connector port when PORT is unset. */
export const DefaultConnectorPort = 48456;

/** Default hosted frontend origin for local development when CONNECTOR_WEB_ORIGIN is unset. */
export const DefaultWebOrigin = "http://localhost:3000";

/** Environment variable naming explicit local development web origins. */
export const ConnectorDevOriginsEnvName = "CONNECTOR_DEV_ORIGINS";

/**
 * Default local development web origins used when CONNECTOR_WEB_ORIGIN is
 * unset. These are fixed defaults, not inferred from arbitrary localhost ports.
 */
export const DefaultDevWebOrigins: ReadonlyArray<string> = [
  DefaultWebOrigin,
  "http://127.0.0.1:3000",
];

/**
 * Validate and normalize an exact absolute http(s) origin.
 * Rejects credentials, paths, query strings, fragments, whitespace, and
 * wildcards.
 */
export const normalizeOrigin = (value: string): string | undefined => {
  if (value.length === 0 || value !== value.trim() || value.includes("*")) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return undefined;
  }
  if (url.username !== "" || url.password !== "") {
    return undefined;
  }
  if (url.search !== "" || url.hash !== "") {
    return undefined;
  }
  if (url.pathname !== "/") {
    return undefined;
  }
  if (url.origin.includes("*")) {
    return undefined;
  }
  return url.origin;
};

/**
 * Parse a comma-separated list of exact origins. An empty string explicitly
 * represents an empty allowlist; blank entries in a non-empty list are invalid.
 */
export const parseOriginList = (
  value: string,
): Result.Result<ReadonlyArray<string>, string> => {
  if (value === "") {
    return Result.succeed([]);
  }
  const origins: Array<string> = [];
  for (const entry of value.split(",")) {
    const trimmed = entry.trim();
    const origin = normalizeOrigin(trimmed);
    if (origin === undefined) {
      return Result.fail(trimmed.length === 0 ? "empty origin entry" : trimmed);
    }
    origins.push(origin);
  }
  return Result.succeed([...new Set(origins)]);
};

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

/** Parse a token string against the shared connector token rule. */
export const parseConnectorTokenString = (
  value: string,
): Option.Option<string> =>
  Schema.decodeUnknownOption(ConnectorTokenSchema)(value);

/** Parse a canonical decimal port string from 1 to 65535. */
export const parseConnectorPortString = (
  value: string,
): Option.Option<number> =>
  Schema.decodeUnknownOption(ConnectorPortStringSchema)(value);

export const ConnectorCredentialsSchema = Schema.Struct({
  token: Schema.RedactedFromValue(ConnectorTokenSchema),
  port: ConnectorPortSchema,
});

export type ConnectorCredentials = typeof ConnectorCredentialsSchema.Type;

export const isValidConnectorToken = (value: string): boolean =>
  Schema.is(ConnectorTokenSchema)(value);

export const isValidConnectorPort = (value: number): boolean =>
  Schema.is(ConnectorPortSchema)(value);

/** Typed failure for operator-supplied port input. */
export class InvalidConnectorPort extends Schema.TaggedError<InvalidConnectorPort>()(
  "InvalidConnectorPort",
  {
    reason: Schema.Literals(["empty", "invalid"]),
    message: Schema.String,
  },
) {}

export type ConnectorPortInputResult = Result.Result<
  number,
  InvalidConnectorPort
>;

/**
 * Parse operator-supplied port input shared by the CLI and Connect gate.
 * Trims surrounding whitespace and accepts only canonical decimal ports in
 * 1..65535, matching the fragment handoff codec.
 */
export const parseConnectorPortInput = (
  value: string,
): ConnectorPortInputResult => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return Result.fail(
      new InvalidConnectorPort({
        reason: "empty",
        message: "Enter a port between 1 and 65535.",
      }),
    );
  }
  const port = Option.getOrUndefined(
    Schema.decodeUnknownOption(ConnectorPortStringSchema)(trimmed),
  );
  if (port === undefined) {
    return Result.fail(
      new InvalidConnectorPort({
        reason: "invalid",
        message: "Port must be a whole number between 1 and 65535.",
      }),
    );
  }
  return Result.succeed(port);
};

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
