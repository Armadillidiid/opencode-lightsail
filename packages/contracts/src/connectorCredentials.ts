import { Option, Result, Schema, SchemaGetter } from "effect";

/** Default Local connector port when PORT is unset. */
export const DefaultConnectorPort = 48456;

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
