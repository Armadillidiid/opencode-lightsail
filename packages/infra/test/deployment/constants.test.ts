import { describe, expect, it } from "vitest";
import { DEPLOYMENT } from "../../lib/deployment/constants.ts";
import {
  INSTALLED_FILES,
  isInstalled,
  resolveInstalledAsset,
} from "../../lib/user-data/manifest.ts";
import { extractInstalledFile, readAsset, renderFixture } from "../helpers.ts";

describe("deployment constants", () => {
  it("defines shared deployment identity and paths", () => {
    expect(DEPLOYMENT).toMatchObject({
      port: 49374,
      user: "ubuntu",
      home: "/home/ubuntu",
      workspace: "/home/ubuntu/workspace",
      opencodeBin: "/home/ubuntu/.opencode/bin/opencode",
      baseDir: "/opt/opencode",
      binDir: "/opt/opencode/bin",
      backupDir: "/opt/opencode/backups",
      secretsPath: "/opt/opencode/secrets.env",
      commonScriptPath: "/opt/opencode/bin/opencode-common.sh",
      caddyfilePath: "/etc/caddy/Caddyfile",
      tailscaleSetupScriptPath: "/opt/opencode/bin/tailscale-setup.sh",
      tailscaleServeStatePath: "/opt/opencode/tailscale-serve.state",
      tailscaleLockPath: "/run/opencode-tailscale.lock",
      configDir: "/home/ubuntu/.config/opencode",
      dbPath: "/home/ubuntu/.local/share/opencode/opencode.db",
    });
  });

  it("installs the shared helper and deployment targets from the manifest", () => {
    expect(INSTALLED_FILES).toContainEqual({
      asset: "opencode-common.sh",
      target: DEPLOYMENT.commonScriptPath,
      mode: "0644",
    });
    expect(INSTALLED_FILES).toContainEqual({
      asset: "fetch-secrets.sh",
      target: `${DEPLOYMENT.binDir}/fetch-secrets.sh`,
      mode: "0750",
    });
    expect(INSTALLED_FILES).toContainEqual({
      asset: "update.sh",
      target: `${DEPLOYMENT.binDir}/update.sh`,
      mode: "0750",
    });
    expect(INSTALLED_FILES).toContainEqual({
      asset: "backup-sync.sh",
      target: `${DEPLOYMENT.binDir}/backup-sync.sh`,
      mode: "0750",
    });
    expect(INSTALLED_FILES).toContainEqual({
      asset: "tailscale-setup.sh",
      target: DEPLOYMENT.tailscaleSetupScriptPath,
      mode: "0750",
      exposures: ["tailscale"],
    });
    expect(INSTALLED_FILES).toContainEqual({
      asset: "motd",
      target: "/etc/update-motd.d/99-opencode-bazook",
      mode: "0755",
      exposures: ["caddy"],
    });
    expect(INSTALLED_FILES).toContainEqual({
      asset: "Caddyfile",
      target: DEPLOYMENT.caddyfilePath,
      mode: "0644",
      tlsVariant: { auto: "Caddyfile", http: "Caddyfile.http" },
      exposures: ["caddy"],
    });
    expect(INSTALLED_FILES).toContainEqual({
      asset: "motd-tailscale.sh",
      target: "/etc/update-motd.d/99-opencode-bazook",
      mode: "0755",
      exposures: ["tailscale"],
    });
  });

  it("filters exposure-tagged manifest entries and resolves Caddy TLS variants", () => {
    const caddy = INSTALLED_FILES.filter((file) => isInstalled(file, "caddy"));
    const tailscale = INSTALLED_FILES.filter((file) =>
      isInstalled(file, "tailscale"),
    );
    const caddyAssets = caddy.map((file) => file.asset);
    const tailscaleAssets = tailscale.map((file) => file.asset);
    expect(caddyAssets).toContain("motd");
    expect(caddyAssets).toContain("Caddyfile");
    expect(caddyAssets).not.toContain("tailscale-setup.sh");
    expect(caddyAssets).not.toContain("motd-tailscale.sh");
    expect(tailscaleAssets).not.toContain("tailscale-setup-wrapper.sh");
    expect(tailscaleAssets).toContain("tailscale-setup.sh");
    expect(tailscaleAssets).toContain("motd-tailscale.sh");
    expect(tailscaleAssets).not.toContain("motd");
    expect(tailscaleAssets).not.toContain("Caddyfile");
    expect(tailscaleAssets).toContain("opencode-common.sh");
    expect(tailscaleAssets).toContain("fetch-secrets.sh");
    expect(tailscaleAssets).toContain("update.sh");
    expect(tailscaleAssets).toContain("backup-sync.sh");
    expect(resolveInstalledAsset(caddy[0], "auto")).toBe(caddy[0].asset);
    const caddyfile = caddy.find((file) => file.asset === "Caddyfile");
    if (!caddyfile) throw new Error("Expected Caddyfile manifest entry");
    expect(resolveInstalledAsset(caddyfile, "auto")).toBe("Caddyfile");
    expect(resolveInstalledAsset(caddyfile, "http")).toBe("Caddyfile.http");
  });

  it("installs exactly one MOTD target per exposure", () => {
    const target = "/etc/update-motd.d/99-opencode-bazook";
    for (const [exposure, asset] of [
      ["caddy", "motd"],
      ["tailscale", "motd-tailscale.sh"],
    ] as const) {
      const matches = INSTALLED_FILES.filter(
        (file) => isInstalled(file, exposure) && file.target === target,
      );
      expect(matches).toHaveLength(1);
      expect(matches[0].asset).toBe(asset);
      expect(matches[0].mode).toBe("0755");
    }
  });

  it("keeps deployment literals as tokens in rendered assets", () => {
    for (const asset of [
      "bootstrap.sh",
      "opencode-common.sh",
      "update.sh",
      "backup-sync.sh",
      "fetch-secrets.sh",
      "opencode.service",
      "opencode-secrets.service",
      "opencode-backup.cron",
      "motd",
      "Caddyfile",
      "Caddyfile.http",
      "bootstrap-tailscale.sh",
      "motd-tailscale.sh",
      "tailscale-setup.sh",
      "user-data-stub.sh",
    ]) {
      const content = readAsset(asset);
      expect(content).not.toContain(String(DEPLOYMENT.port));
      expect(content).not.toContain(DEPLOYMENT.home);
      expect(content).not.toContain(DEPLOYMENT.baseDir);
    }
    expect(readAsset("Caddyfile")).toContain("__OPENCODE_PORT__");
    expect(readAsset("opencode-common.sh")).toContain("__OPENCODE_PORT__");
    expect(readAsset("bootstrap.sh")).toContain("__COMMON_HELPERS__");
    expect(readAsset("bootstrap-tailscale.sh")).toContain(
      "__TAILSCALE_HOSTNAME__",
    );
    expect(readAsset("bootstrap-tailscale.sh")).not.toContain("__HOSTNAME__");
    expect(readAsset("bootstrap-tailscale.sh")).toContain(
      "__TAILSCALE_SETUP_SCRIPT__ apply",
    );
    expect(readAsset("bootstrap-tailscale.sh")).not.toMatch(/caddy/i);
    expect(readAsset("motd-tailscale.sh")).toContain(
      "__TAILSCALE_SETUP_SCRIPT__",
    );
    expect(readAsset("motd-tailscale.sh")).toContain(
      "__TAILSCALE_AUTH_KEY_PARAMETER_NAME__",
    );
    expect(readAsset("motd-tailscale.sh")).toContain("__TAILSCALE_NODE_TAG__");
    expect(readAsset("motd-tailscale.sh")).not.toMatch(/caddy/i);
    for (const asset of [
      "bootstrap-tailscale.sh",
      "motd-tailscale.sh",
      "tailscale-setup.sh",
    ]) {
      const content = readAsset(asset);
      expect(content).not.toContain(DEPLOYMENT.tailscaleSetupScriptPath);
      expect(content).not.toContain(DEPLOYMENT.tailscaleServeStatePath);
      expect(content).not.toContain(DEPLOYMENT.tailscaleLockPath);
      expect(content).not.toContain("tailscale-setup-wrapper");
      expect(content).not.toContain("TAILSCALE_AUTH_KEY_OBJECT");
      expect(content).not.toContain("TAILSCALE_SETUP_SCRIPT_OBJECT");
    }
    for (const stale of [
      "tailscale-setup-wrapper",
      "TAILSCALE_AUTH_KEY_OBJECT",
      "TAILSCALE_SETUP_SCRIPT_OBJECT",
      "set-resource-access-for-bucket",
      "s3 rm",
      "s3 cp",
      "head-object",
      "auth-key object",
    ]) {
      expect(readAsset("tailscale-setup.sh")).not.toContain(stale);
      expect(readAsset("motd-tailscale.sh")).not.toContain(stale);
      expect(readAsset("bootstrap-tailscale.sh")).not.toContain(stale);
    }
    for (const token of [
      "__REGION__",
      "__OPENCODE_PORT__",
      "__TAILSCALE_HOSTNAME__",
      "__TAILSCALE_ACCESS__",
      "__TAILSCALE_HTTPS_PORT__",
      "__TAILSCALE_AUTH_KEY_PARAMETER_NAME__",
      "__TAILSCALE_NODE_TAG__",
      "__TAILSCALE_SERVE_STATE_PATH__",
      "__TAILSCALE_LOCK_PATH__",
    ]) {
      expect(readAsset("tailscale-setup.sh")).toContain(token);
    }
    expect(readAsset("tailscale-setup.sh")).not.toContain("__BUCKET__");
    const stubTemplate = readAsset("user-data-stub.sh");
    expect(stubTemplate).toContain("__USER_DATA_LOG__");
    expect(stubTemplate).toContain("__BOOTSTRAP_PATH__");
    expect(stubTemplate).toContain("__CLOUDFORMATION_SIGNAL_HELPERS__");
  });

  it("renders the shared deployment values into installed files", () => {
    const script = renderFixture();
    const caddyfile = extractInstalledFile(script, DEPLOYMENT.caddyfilePath);
    expect(caddyfile).toContain(`reverse_proxy 127.0.0.1:${DEPLOYMENT.port} {`);
    expect(script).toContain(
      `HEALTH_URL="http://127.0.0.1:${DEPLOYMENT.port}/api/info"`,
    );
    expect(script).toContain(`WorkingDirectory=${DEPLOYMENT.workspace}`);
    expect(script).toContain(
      `ExecStart=${DEPLOYMENT.opencodeBin} serve --service`,
    );
    expect(script).toContain(`ExecStart=${DEPLOYMENT.binDir}/fetch-secrets.sh`);
    expect(script).toContain(`source ${DEPLOYMENT.commonScriptPath}`);
  });
});
