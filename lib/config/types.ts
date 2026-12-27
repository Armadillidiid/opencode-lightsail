import {
  DNS_MODES,
  EXPOSURE_MODES,
  TAILSCALE_ACCESS_MODES,
  TAILSCALE_HTTPS_PORTS,
  TLS_MODES,
} from "./constants.ts";

/** `manual` creates no DNS resources; `route53` creates only an A record. */
export type DnsMode = (typeof DNS_MODES)[number];

/** `auto` serves hostname HTTPS via Caddy; `http` serves plain HTTP on port 80. */
export type TlsMode = (typeof TLS_MODES)[number];

/** `caddy` exposes public TLS/HTTP ports; `tailscale` exposes via Tailscale Serve or Funnel. */
export type ExposureMode = (typeof EXPOSURE_MODES)[number];

export type TailscaleAccess = (typeof TAILSCALE_ACCESS_MODES)[number];

export type TailscaleHttpsPort = (typeof TAILSCALE_HTTPS_PORTS)[number];

export interface TailscaleConfig {
  hostname: string;
  access: TailscaleAccess;
  httpsPort: TailscaleHttpsPort;
  authKeyParameterName: string;
  authKeyObject: string;
  setupScriptObject: string;
}

export interface DnsManual {
  mode: "manual";
}

export interface DnsRoute53 {
  mode: "route53";
  hostedZoneId: string;
}

/** Normalized DNS setup after validation: route53 always carries a hosted zone. */
export type DnsConfig = DnsManual | DnsRoute53;

/** Fully validated config consumed by the stack and user-data renderer. */
export interface ResolvedConfig {
  hostname: string;
  instanceName: string;
  bundleId: string;
  blueprintId: string;
  availabilityZone: string;
  opencodeVersion: string;
  region: string;
  dns: DnsConfig;
  tlsMode: TlsMode;
  recordName: string;
  bucketName: string;
  backupRetentionDays: number;
  exposure: ExposureMode;
  tailscale: TailscaleConfig | undefined;
}
