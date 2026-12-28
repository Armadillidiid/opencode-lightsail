import { Context, Effect, Layer, Redacted } from "effect";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const TokenBytes = 32;

export const generateToken = (): Redacted.Redacted<string> =>
  Redacted.make(randomBytes(TokenBytes).toString("base64url"));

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
): boolean =>
  tokensEqualTimingSafe(Redacted.value(credential), Redacted.value(expected));

export interface ConnectorTokenService {
  readonly verify: (credential: Redacted.Redacted<string>) => boolean;
}

export const makeConnectorToken = (
  token: string | Redacted.Redacted<string>,
): ConnectorTokenService => {
  const redacted = typeof token === "string" ? Redacted.make(token) : token;
  return {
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
