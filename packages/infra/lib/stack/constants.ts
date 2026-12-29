/**
 * Stack-only infrastructure constants. Caddy exposure opens SSH plus HTTP/HTTPS
 * to IPv4; Tailscale exposure would open SSH only. The DLM snapshot runs daily
 * at 03:00 UTC before the 04:30 UTC nightly backup.
 */
import { PROJECT } from "../config/environment.ts";
import type { ExposureMode } from "../config/types.ts";

export const SSH_PORT = 22;
export const CADDY_PUBLIC_PORTS = [SSH_PORT, 80, 443] as const;
export const TAILSCALE_PUBLIC_PORTS = [SSH_PORT] as const;
export const publicPortsFor = (exposure: ExposureMode): readonly number[] =>
  exposure === "tailscale" ? TAILSCALE_PUBLIC_PORTS : CADDY_PUBLIC_PORTS;
export const SNAPSHOT_TIME_OF_DAY = "03:00";
export const SNAPSHOT_CRON_EXPRESSION = "cron(0 3 * * ? *)";
export const DNS_RECORD_TTL_MINUTES = 5;
export const ROOT_VOLUME_SIZE_GIB = 80;
/** Canonical Ubuntu 24.04 amd64 root device name. */
export const ROOT_DEVICE_NAME = "/dev/sda1";
export const BACKUP_PREFIX = "backups/";

/** Tags applied to every tagged stack resource (project, managed-by, deployment). */
export const stackTags = (
  deploymentId: string,
): Array<{ key: string; value: string }> => [
  { key: "project", value: PROJECT },
  { key: "managed-by", value: "cdk" },
  { key: "deployment", value: deploymentId },
];
