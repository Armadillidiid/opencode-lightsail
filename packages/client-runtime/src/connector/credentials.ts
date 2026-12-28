import type { Redacted } from "effect";

export const DefaultConnectorPort = 48456;

export interface ConnectorCredentials {
  readonly token: Redacted.Redacted<string>;
  readonly port: number;
}

export interface ConnectorDisconnectedState {
  readonly status: "disconnected";
}

export interface ConnectorConnectedState {
  readonly status: "connected";
  readonly port: number;
  readonly baseUrl: string;
  readonly token: Redacted.Redacted<string>;
}

export type ConnectorConnectionState =
  | ConnectorDisconnectedState
  | ConnectorConnectedState;

const tokenPattern = /^[A-Za-z0-9_-]{1,1024}$/;

export const isValidConnectorToken = (value: string): boolean =>
  tokenPattern.test(value);

export const isValidConnectorPort = (value: number): boolean =>
  Number.isInteger(value) && value >= 1 && value <= 65535;

export const ConnectorHost = "127.0.0.1";

export const connectorBaseUrl = (port: number): string =>
  `http://${ConnectorHost}:${port}`;
