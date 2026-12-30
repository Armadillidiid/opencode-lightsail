import { DefaultInstanceType } from "./deployment-presets.ts";

export const DeploymentSteps = ["size", "access", "region", "review"] as const;
export type DeploymentStep = (typeof DeploymentSteps)[number];

export const AccessModes = ["http", "domain"] as const;
export type AccessMode = (typeof AccessModes)[number];
export type DnsMode = "manual" | "route53";

export type DeploymentFormField =
  | "instanceType"
  | "exposure"
  | "tlsMode"
  | "hostname"
  | "dnsMode"
  | "hostedZoneId"
  | "region";

export interface DeploymentFieldError {
  readonly field: DeploymentFormField;
  readonly message: string;
}

export interface DeploymentFormState {
  readonly step: DeploymentStep;
  readonly instanceType: string;
  readonly exposure: "caddy";
  readonly tlsMode: "http" | "auto";
  readonly hostname: string;
  readonly dnsMode: DnsMode;
  readonly hostedZoneId: string;
  readonly region: string;
}

export const initialDeploymentFormState: DeploymentFormState = {
  step: "size",
  instanceType: DefaultInstanceType,
  exposure: "caddy",
  tlsMode: "http",
  hostname: "",
  dnsMode: "manual",
  hostedZoneId: "",
  region: "",
};

export const accessModeOf = (state: DeploymentFormState): AccessMode =>
  state.tlsMode === "auto" ? "domain" : "http";

export const trimmedInstanceType = (state: DeploymentFormState): string =>
  state.instanceType.trim();
export const trimmedHostname = (state: DeploymentFormState): string =>
  state.hostname.trim();
export const trimmedHostedZoneId = (state: DeploymentFormState): string =>
  state.hostedZoneId.trim();
export const trimmedRegion = (state: DeploymentFormState): string =>
  state.region.trim();
