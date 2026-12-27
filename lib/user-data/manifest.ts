import type { ExposureMode, TlsMode } from "../config/types.ts";
import { DEPLOYMENT } from "../deployment/constants.ts";
import {
  COMMON_HELPER_ASSET,
  TAILSCALE_SETUP_WRAPPER_ASSET,
} from "./constants.ts";
import type { InstalledFile } from "./types.ts";

/**
 * Single manifest of files written by bootstrap. Targets come from DEPLOYMENT or
 * fixed system paths; modes are explicit (scripts 0750, config/units 0644).
 * tlsVariant selects Caddyfile (auto) or Caddyfile.http (http) for the same
 * target.
 */
export const INSTALLED_FILES: readonly InstalledFile[] = [
  {
    asset: "fetch-secrets.sh",
    target: `${DEPLOYMENT.binDir}/fetch-secrets.sh`,
    mode: "0750",
  },
  {
    asset: COMMON_HELPER_ASSET,
    target: DEPLOYMENT.commonScriptPath,
    mode: "0644",
  },
  {
    asset: "opencode-secrets.service",
    target: "/etc/systemd/system/opencode-secrets.service",
    mode: "0644",
  },
  {
    asset: "update.sh",
    target: `${DEPLOYMENT.binDir}/update.sh`,
    mode: "0750",
  },
  {
    asset: "backup-sync.sh",
    target: `${DEPLOYMENT.binDir}/backup-sync.sh`,
    mode: "0750",
  },
  {
    asset: "opencode.service",
    target: "/etc/systemd/system/opencode.service",
    mode: "0644",
  },
  {
    asset: "opencode-backup.cron",
    target: "/etc/cron.d/opencode-backup",
    mode: "0644",
  },
  {
    asset: "motd",
    target: "/etc/update-motd.d/99-opencode-lightsail",
    mode: "0755",
    exposures: ["caddy"],
  },
  {
    asset: "Caddyfile",
    target: DEPLOYMENT.caddyfilePath,
    mode: "0644",
    tlsVariant: { auto: "Caddyfile", http: "Caddyfile.http" },
    exposures: ["caddy"],
  },
  {
    asset: TAILSCALE_SETUP_WRAPPER_ASSET,
    target: DEPLOYMENT.tailscaleSetupScriptPath,
    mode: "0750",
    exposures: ["tailscale"],
  },
  {
    asset: "motd-tailscale.sh",
    target: "/etc/update-motd.d/99-opencode-lightsail",
    mode: "0755",
    exposures: ["tailscale"],
  },
];

/** Returns the TLS-specific asset variant for a manifest entry, or its default asset. */
export const resolveInstalledAsset = (
  file: InstalledFile,
  tlsMode: TlsMode,
): string => file.tlsVariant?.[tlsMode] ?? file.asset;

/** Returns whether a manifest entry is installed for the configured exposure mode. */
export const isInstalled = (
  file: InstalledFile,
  exposure: ExposureMode,
): boolean => file.exposures === undefined || file.exposures.includes(exposure);
