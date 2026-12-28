import { Context, Effect, Layer, Redacted } from "effect";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const TokenBytes = 32;

const bearerHeaderPattern = /^Bearer +(\S+)$/i;

export const generateToken = (): Redacted.Redacted<string> =>
  Redacted.make(randomBytes(TokenBytes).toString("base64url"));

export const parseBearerHeader = (
  authorization: string | undefined,
): string | undefined => {
  if (authorization === undefined) {
    return undefined;
  }
  const match = bearerHeaderPattern.exec(authorization.trim());
  if (match === null) {
    return undefined;
  }
  const credential = match[1];
  return credential.length === 0 ? undefined : credential;
};

const hashToken = (value: string): Buffer =>
  createHash("sha256").update(value, "utf8").digest();

export const tokensEqualTimingSafe = (
  candidate: string,
  expected: string,
): boolean => {
  if (candidate.length === 0 || expected.length === 0) {
    return false;
  }
  return timingSafeEqual(hashToken(candidate), hashToken(expected));
};

export const verifyCredential = (
  credential: Redacted.Redacted<string>,
  expected: Redacted.Redacted<string>,
): boolean => {
  const candidate = Redacted.value(credential).trim();
  if (candidate.length === 0 || /\s/.test(candidate)) {
    return false;
  }
  const expectedValue = Redacted.value(expected);
  if (expectedValue.length === 0) {
    return false;
  }
  return tokensEqualTimingSafe(candidate, expectedValue);
};

export const verifyBearerHeader = (
  authorization: string | undefined,
  expected: Redacted.Redacted<string>,
): boolean => {
  const candidate = parseBearerHeader(authorization);
  if (candidate === undefined) {
    return false;
  }
  return verifyCredential(Redacted.make(candidate), expected);
};

export interface ConnectorTokenService {
  readonly token: Redacted.Redacted<string>;
  readonly verify: (credential: Redacted.Redacted<string>) => boolean;
}

export const makeConnectorToken = (
  token: string | Redacted.Redacted<string>,
): ConnectorTokenService => {
  const redacted = typeof token === "string" ? Redacted.make(token) : token;
  return {
    token: redacted,
    verify: (credential) => verifyCredential(credential, redacted),
  };
};

export class ConnectorToken extends Context.Service<
  ConnectorToken,
  ConnectorTokenService
>()("opencode-bazook/server/ConnectorToken") {
  static readonly layer = Layer.effect(
    ConnectorToken,
    Effect.sync(() => makeConnectorToken(generateToken())),
  );

  static readonly layerOf = (
    token: string | Redacted.Redacted<string>,
  ): Layer.Layer<ConnectorToken> =>
    Layer.succeed(ConnectorToken, makeConnectorToken(token));
}
