/**
 * Stack-only infrastructure constants. Firewall ports are listed explicitly
 * because specifying ports replaces Lightsail defaults; they open as inbound TCP
 * to IPv4 and IPv6. Daily AutoSnapshot runs at 03:00 UTC, before the 04:30 UTC
 * nightly backup. The private Lightsail bucket uses the small_1_0 bundle.
 */
import { PROJECT } from "../config/environment.ts";
import type { ExposureMode } from "../config/types.ts";

export const SSH_PORT = 22;
export const CADDY_PUBLIC_PORTS = [SSH_PORT, 80, 443] as const;
export const TAILSCALE_PUBLIC_PORTS = [SSH_PORT] as const;
export const publicPortsFor = (exposure: ExposureMode): readonly number[] =>
  exposure === "tailscale" ? TAILSCALE_PUBLIC_PORTS : CADDY_PUBLIC_PORTS;
export const SNAPSHOT_TIME_OF_DAY = "03:00";
export const BUCKET_BUNDLE_ID = "small_1_0";
export const DNS_RECORD_TTL_MINUTES = 5;

/** Tags applied to every tagged stack resource (project, managed-by). */
export const stackTags = (): Array<{ key: string; value: string }> => [
  { key: "project", value: PROJECT },
  { key: "managed-by", value: "cdk" },
];
