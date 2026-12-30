import {
  type AccessMode,
  type DeploymentFormState,
  type DnsMode,
  trimmedHostname,
  trimmedHostedZoneId,
  trimmedRegion,
} from "./deployment-form-state.ts";

export type DeploymentRegionMode = "default" | "override";

export interface DeploymentRegionSummary {
  readonly mode: DeploymentRegionMode;
  readonly heading: string;
  readonly region?: string;
}

export const summarizeDeploymentRegion = (
  state: DeploymentFormState,
  defaultRegion?: string,
): DeploymentRegionSummary => {
  const region = trimmedRegion(state);
  if (region === "") {
    return {
      mode: "default",
      heading: "Account default",
      ...(defaultRegion === undefined ? {} : { region: defaultRegion }),
    };
  }
  return {
    mode: "override",
    heading: "Explicit override",
    region,
  };
};

export interface DeploymentAccessSummary {
  readonly mode: AccessMode;
  readonly heading: string;
  readonly exposure: "caddy";
  readonly tlsMode: "http" | "auto";
  readonly hostname?: string;
  readonly dnsMode?: DnsMode;
  readonly hostedZoneId?: string;
}

export const summarizeDeploymentAccess = (
  state: DeploymentFormState,
): DeploymentAccessSummary => {
  if (state.tlsMode === "http") {
    return {
      mode: "http",
      heading: "Caddy HTTP",
      exposure: state.exposure,
      tlsMode: "http",
    };
  }
  const hostname = trimmedHostname(state);
  if (state.dnsMode === "route53") {
    return {
      mode: "domain",
      heading: "Caddy Domain",
      exposure: state.exposure,
      tlsMode: "auto",
      hostname,
      dnsMode: "route53",
      hostedZoneId: trimmedHostedZoneId(state),
    };
  }
  return {
    mode: "domain",
    heading: "Caddy Domain",
    exposure: state.exposure,
    tlsMode: "auto",
    hostname,
    dnsMode: "manual",
  };
};
