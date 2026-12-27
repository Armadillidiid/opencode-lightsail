import { createHash, randomBytes } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { DEPLOYMENT } from "../../lib/deployment/constants.ts";
import { compressUserData } from "../../lib/user-data/compress.ts";
import { renderUserData } from "../../lib/user-data/render.ts";
import {
  assertShellSyntax,
  extractBootstrap,
  extractInstalledFile,
  readAsset,
  renderFixture,
  renderTailscaleFixture,
  TAILSCALE_FIXTURE,
  USER_DATA_BUDGET_BYTES,
  USER_DATA_ENCODED_BUDGET_BYTES,
  userDataSizes,
} from "../helpers.ts";

describe("renderUserData", () => {
  const script = renderFixture();

  it("survives the Lightsail sh prefix by handing a strict bash script to bash", () => {
    const lightsailPrefix =
      "#!/bin/sh\necho Lightsail: Starting Instance Initialization.\n\n";
    const lines = (lightsailPrefix + script).split("\n");
    const firstOwnLine = lines.indexOf("#!/bin/sh", 1);
    expect(lines[firstOwnLine + 1]).toBe(
      "cat > /usr/local/sbin/opencode-bootstrap.sh <<'OPENCODE_BOOTSTRAP_EOF'",
    );
    expect(lines[firstOwnLine + 2]).toBe("#!/bin/bash");
    expect(lines[firstOwnLine + 3]).toBe("set -euo pipefail");
    expect(
      script
        .trimEnd()
        .endsWith("exec /bin/bash /usr/local/sbin/opencode-bootstrap.sh"),
    ).toBe(true);
  });

  it("substitutes the hostname, bucket name, region, and OpenCode version", () => {
    expect(script).toContain("host=test.example.com");
    expect(script).toContain('BUCKET="opencode-lightsail-123456789012"');
    expect(script).toContain('REGION="eu-west-2"');
    expect(script).toContain('--version "2.6.4"');
    expect(script).not.toContain("__HOSTNAME__");
    expect(script).not.toContain("__BUCKET__");
    expect(script).not.toContain("__REGION__");
    expect(script).not.toContain("__OPENCODE_VERSION__");
  });

  it("supports an overridden OpenCode version", () => {
    const custom = renderFixture({ opencodeVersion: "2.7.0" });
    expect(custom).toContain('--version "2.7.0"');
    expect(custom).not.toContain('--version "2.6.4"');
    expect(custom.match(/__[A-Z_]+__/g) ?? []).toEqual([]);
  });

  it("substitutes backup retention into the backup script", () => {
    expect(script).toContain('RETENTION_DAYS="${RETENTION_DAYS:-30}"');
    expect(script).not.toContain("__BACKUP_RETENTION_DAYS__");
    const custom = renderFixture({ backupRetentionDays: 7 });
    expect(custom).toContain('RETENTION_DAYS="${RETENTION_DAYS:-7}"');
    expect(custom).not.toContain('RETENTION_DAYS="${RETENTION_DAYS:-30}"');
    expect(custom.match(/__[A-Z_]+__/g) ?? []).toEqual([]);
  });

  it("leaves no placeholder tokens behind", () => {
    expect(script.match(/__[A-Z_]+__/g) ?? []).toEqual([]);
  });

  it("rejects unresolved placeholder tokens", () => {
    expect(() =>
      renderFixture({ hostname: "test.__LEFTOVER__.example.com" }),
    ).toThrow(/Unreplaced user-data tokens: __LEFTOVER__/);
  });

  it("contains no embedded secret values", () => {
    expect(script).toContain(
      'echo "OPENCODE_PASSWORD=$(openssl rand -hex 32)"',
    );
    expect(script).not.toMatch(/OPENCODE_PASSWORD=[0-9a-f]{16,}/);
    expect(script).not.toContain("AWS_SECRET_ACCESS_KEY");
    expect(script).not.toContain("AWS_ACCESS_KEY_ID");
  });

  it("writes the required scripts and systemd units with restrictive modes", () => {
    for (const target of [
      "/opt/opencode/bin/fetch-secrets.sh",
      "/opt/opencode/bin/opencode-common.sh",
      "/opt/opencode/bin/update.sh",
      "/opt/opencode/bin/backup-sync.sh",
      "/etc/systemd/system/opencode-secrets.service",
      "/etc/systemd/system/opencode.service",
      "/etc/caddy/Caddyfile",
      "/etc/cron.d/opencode-backup",
    ]) {
      expect(script).toContain(`cat > ${target} <<'OPENCODE_FILE_EOF'`);
    }
    expect(script).toContain("chmod 0750 /opt/opencode/bin/fetch-secrets.sh");
    expect(script).toContain("chmod 0644 /opt/opencode/bin/opencode-common.sh");
    expect(script).toContain("chmod 0750 /opt/opencode/bin/update.sh");
    expect(script).toContain("chmod 0750 /opt/opencode/bin/backup-sync.sh");
    expect(script).toContain(
      "chmod 0644 /etc/systemd/system/opencode-secrets.service",
    );
    expect(script).toContain("chmod 0644 /etc/systemd/system/opencode.service");
    expect(script).toContain("chmod 0644 /etc/caddy/Caddyfile");
    expect(script).toContain("chmod 0644 /etc/cron.d/opencode-backup");
  });

  it("installs the baseline toolchain, Node 24, pnpm 11.24.0, and no tmux", () => {
    expect(script).toContain(
      "apt_get install -y git build-essential python3 jq ripgrep libstdc++6 libgcc-s1",
    );
    expect(script).toContain("apt_get install -y sqlite3 cron");
    expect(script).toContain("https://deb.nodesource.com/setup_24.x");
    expect(script).toContain("apt_get install -y nodejs");
    expect(script).toContain("npm install --global pnpm@11.24.0");
    expect(script).not.toMatch(/apt_get install[^\n]*\btmux\b/);
    expect(script).not.toContain("tmux");
  });

  it("installs GitHub CLI and Docker Engine without ghq or a baked-in git identity", () => {
    expect(script).toContain("https://download.docker.com/linux/ubuntu/gpg");
    expect(script).toContain("/etc/apt/keyrings/docker.asc");
    expect(script).toContain("/etc/apt/sources.list.d/docker.list");
    expect(script).toContain(
      "apt_get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin",
    );
    expect(script).toContain("systemctl enable --now docker.service");
    expect(script).toContain("usermod -aG docker ubuntu");
    expect(script).toContain(
      "https://cli.github.com/packages/githubcli-archive-keyring.gpg",
    );
    expect(script).toContain("/etc/apt/sources.list.d/github-cli.list");
    expect(script).toContain("apt_get install -y gh");
  });

  it("enables a persistent 2G swapfile with a dd fallback", () => {
    expect(script).toContain("SWAPFILE=/swapfile");
    expect(script).toContain("SWAP_SIZE=2G");
    expect(script).toContain('fallocate -l "${SWAP_SIZE}" "${SWAPFILE}"');
    expect(script).toContain(
      'dd if=/dev/zero of="${SWAPFILE}" bs=1M count=2048 status=none',
    );
    expect(script).toContain('swapon "${SWAPFILE}"');
    expect(script).toContain("/etc/fstab");
  });

  it("installs OpenCode from the official installer as ubuntu at the pinned version", () => {
    expect(script).toContain("https://opencode.ai/v2/install");
    expect(script).toContain(
      'as_ubuntu bash "${installer_tmp}" --version "2.6.4" --no-modify-path',
    );
    expect(script).toContain("/home/ubuntu/.opencode/bin/opencode");
    expect(script).toContain("installed_version");
    expect(script).toContain("expected OpenCode 2.6.4");
  });

  it("prepares the persistent workspace without repositories or GitHub credentials", () => {
    expect(script).toContain(
      "install -d -m 0755 -o ubuntu -g ubuntu /home/ubuntu/workspace",
    );
    expect(script).toContain("chown ubuntu:ubuntu /home/ubuntu/workspace");
    expect(script).not.toMatch(
      /git clone|GITHUB_TOKEN|ghp_|BEGIN OPENSSH PRIVATE KEY/,
    );
  });

  it("initializes managed service config from fetched secrets after secrets fetch", () => {
    const bootstrap = extractBootstrap(script);
    expect(bootstrap).toContain("systemctl start opencode-secrets.service");
    expect(bootstrap).toContain(
      'as_ubuntu "${opencode_bin}" service set hostname 127.0.0.1',
    );
    expect(bootstrap).toContain(
      'as_ubuntu "${opencode_bin}" service set port 49374',
    );
    expect(bootstrap).toContain(
      'as_ubuntu "${opencode_bin}" service set password "${OPENCODE_PASSWORD}"',
    );
    {
      const helper = extractInstalledFile(script, DEPLOYMENT.commonScriptPath);
      expect(helper).toContain(
        'awk \'/^OPENCODE_PASSWORD=/{sub(/^OPENCODE_PASSWORD=/, ""); print; exit}\' "${file}"',
      );
      expect(bootstrap).toContain(
        'OPENCODE_PASSWORD="$(read_opencode_password "/opt/opencode/secrets.env")"',
      );
    }
    expect(
      bootstrap.indexOf("systemctl start opencode-secrets.service"),
    ).toBeLessThan(bootstrap.indexOf("service set hostname 127.0.0.1"));
    expect(bootstrap.indexOf("service set password")).toBeLessThan(
      bootstrap.indexOf(
        "if systemctl is-active --quiet opencode.service; then",
      ),
    );
    expect(script).not.toMatch(/OPENCODE_PASSWORD=[0-9a-f]{16,}/);
    expect(script).not.toContain('echo "${OPENCODE_PASSWORD}"');
  });

  it("starts and enables the OpenCode unit and polls the authenticated health endpoint", () => {
    expect(script).toContain("systemctl enable opencode-secrets.service");
    expect(script).toContain("systemctl enable opencode.service");
    expect(script).toContain("systemctl start opencode.service");
    expect(script).toContain("systemctl restart opencode.service");
    {
      const helper = extractInstalledFile(script, DEPLOYMENT.commonScriptPath);
      expect(helper).toContain(
        `HEALTH_URL="http://127.0.0.1:${DEPLOYMENT.port}/api/info"`,
      );
      expect(helper).toContain(
        'curl -fsS --max-time 5 --user "opencode:${password}" "${HEALTH_URL}"',
      );
      expect(helper).toContain('for attempt in $(seq 1 "${attempts}")');
    }
    expect(script).toContain('if ! wait_for_health "${OPENCODE_PASSWORD}"');
    expect(script).toContain(
      "journalctl -u opencode.service -n 100 --no-pager",
    );
  });

  it("renders the systemd OpenCode unit as ubuntu with secret env and restart policy", () => {
    expect(script).toContain(
      [
        "[Unit]",
        "Description=OpenCode managed server",
        "Requires=opencode-secrets.service",
        "Wants=network-online.target",
        "After=network-online.target opencode-secrets.service",
        "",
        "[Service]",
        "Type=simple",
        "User=ubuntu",
        "Group=ubuntu",
        "WorkingDirectory=/home/ubuntu/workspace",
        "Environment=HOME=/home/ubuntu",
        "Environment=PATH=/home/ubuntu/.opencode/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "Environment=XDG_CONFIG_HOME=/home/ubuntu/.config",
        "Environment=XDG_STATE_HOME=/home/ubuntu/.local/state",
        "Environment=XDG_DATA_HOME=/home/ubuntu/.local/share",
        "Environment=XDG_CACHE_HOME=/home/ubuntu/.cache",
        "EnvironmentFile=/opt/opencode/secrets.env",
        "ExecStart=/home/ubuntu/.opencode/bin/opencode serve --service",
        "Restart=always",
        "RestartSec=5",
        "TimeoutStopSec=30",
        "KillSignal=SIGTERM",
        "StandardOutput=journal",
        "StandardError=journal",
        "SyslogIdentifier=opencode",
        "",
        "[Install]",
        "WantedBy=multi-user.target",
      ].join("\n"),
    );
  });

  it("logs bootstrap output, installs AWS CLI prerequisites, and starts the secrets unit", () => {
    expect(script).toContain(
      "exec > >(tee -a /var/log/opencode-bootstrap.log) 2>&1",
    );
    expect(script).toContain(
      "apt_get install -y ca-certificates curl unzip openssl",
    );
    expect(script).not.toMatch(/apt_get install[^\n]*\bawscli\b/);
    expect(script).toContain(
      "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip",
    );
    expect(script).toContain(
      "install -d -m 0755 /opt/opencode /opt/opencode/bin",
    );
    expect(script).toContain("systemctl daemon-reload");
    expect(script).toContain("systemctl enable opencode-secrets.service");
    expect(script).toContain("systemctl start opencode-secrets.service");
  });

  it("renders a oneshot secrets unit that orders before dependent services", () => {
    expect(script).toContain(
      [
        "[Unit]",
        "Description=Fetch or create OpenCode secrets from the Lightsail bucket",
        "After=network-online.target",
        "Wants=network-online.target",
        "",
        "[Service]",
        "Type=oneshot",
        "RemainAfterExit=yes",
        "ExecStart=/opt/opencode/bin/fetch-secrets.sh",
        "",
        "[Install]",
        "WantedBy=multi-user.target",
      ].join("\n"),
    );
  });

  it("renders a Caddyfile for the configured hostname with automatic HTTPS and streaming proxy", () => {
    const caddyfile = readAsset("Caddyfile");
    expect(caddyfile).toContain("__HOSTNAME__ {");
    expect(script).toContain(
      [
        "test.example.com {",
        "\treverse_proxy 127.0.0.1:49374 {",
        "\t\t# Stream WebSocket and SSE responses without response buffering.",
        "\t\tflush_interval -1",
        "\t}",
        "}",
      ].join("\n"),
    );
    expect(script).toContain("/etc/caddy/Caddyfile");
    expect(script).not.toMatch(/basic_auth|basicauth|forward_auth/);
    expect(script).not.toContain("__HOSTNAME__");
  });

  it("renders a plain HTTP port 80 catch-all Caddyfile in http TLS mode", () => {
    const httpScript = renderFixture({ tlsMode: "http" });
    const caddyfile = extractInstalledFile(httpScript, "/etc/caddy/Caddyfile");
    expect(caddyfile).toBe(
      [
        "# No-domain/IP-only mode: serve plain HTTP on port 80 without certificates",
        "# or hostname matching, and reverse-proxy to loopback OpenCode.",
        ":80 {",
        "\treverse_proxy 127.0.0.1:49374 {",
        "\t\t# Stream WebSocket and SSE responses without response buffering.",
        "\t\tflush_interval -1",
        "\t}",
        "}",
      ].join("\n"),
    );
    expect(caddyfile).not.toContain("test.example.com");
    expect(caddyfile).not.toContain("__HOSTNAME__");
    expect(httpScript).not.toMatch(/__[A-Z_]+__/g);
  });

  it("renders the hostname HTTPS Caddyfile in auto TLS mode", () => {
    const caddyfile = extractInstalledFile(script, "/etc/caddy/Caddyfile");
    expect(caddyfile).toBe(
      [
        "# Caddy automatically obtains/renews Let's Encrypt certificates for this site",
        "# address, listens publicly on TCP 80 and 443, and redirects HTTP to HTTPS.",
        "test.example.com {",
        "\treverse_proxy 127.0.0.1:49374 {",
        "\t\t# Stream WebSocket and SSE responses without response buffering.",
        "\t\tflush_interval -1",
        "\t}",
        "}",
      ].join("\n"),
    );
    expect(caddyfile).not.toContain(":80 {");
  });

  it("installs Caddy from the official repository, validates its config, and starts it after OpenCode", () => {
    const bootstrap = extractBootstrap(script);
    expect(bootstrap).toContain(
      "https://dl.cloudsmith.io/public/caddy/stable/gpg.key",
    );
    expect(bootstrap).toContain(
      "https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt",
    );
    expect(bootstrap).toContain(
      "/usr/share/keyrings/caddy-stable-archive-keyring.gpg",
    );
    expect(bootstrap).toContain("/etc/apt/sources.list.d/caddy-stable.list");
    expect(bootstrap).toContain("apt_get install -y caddy");
    expect(bootstrap).toContain("systemctl stop caddy.service");
    expect(bootstrap).toContain(
      "caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile",
    );
    expect(bootstrap).toContain("systemctl enable caddy.service");
    expect(bootstrap).toContain("systemctl reload caddy.service");
    expect(bootstrap).toContain("systemctl start caddy.service");
    expect(bootstrap).toContain("systemctl status caddy.service --no-pager");
    expect(bootstrap).toContain(
      "journalctl -u caddy.service -n 100 --no-pager",
    );

    const healthCheck = bootstrap.indexOf(
      'if ! wait_for_health "${OPENCODE_PASSWORD}"; then',
    );
    const caddyStart = bootstrap.indexOf("systemctl start caddy.service");
    expect(healthCheck).toBeGreaterThanOrEqual(0);
    expect(caddyStart).toBeGreaterThan(healthCheck);
    expect(bootstrap.indexOf("caddy validate --config")).toBeLessThan(
      caddyStart,
    );
    expect(bootstrap.indexOf("caddy validate --config")).toBeGreaterThan(
      bootstrap.indexOf("/etc/caddy/Caddyfile"),
    );
    expect(bootstrap).toContain("service set hostname 127.0.0.1");
    expect(bootstrap).toContain("service set port 49374");
  });

  it("prepares backup directories and enables and restarts cron after Caddy is healthy", () => {
    const bootstrap = extractBootstrap(script);
    expect(bootstrap).toContain("install -d -m 0700 /opt/opencode/backups");
    expect(bootstrap).toContain("/var/log/opencode-backup.log");
    expect(bootstrap).toContain("systemctl enable cron.service");
    expect(bootstrap).toContain("systemctl restart cron.service");
    expect(bootstrap.indexOf("systemctl start caddy.service")).toBeLessThan(
      bootstrap.indexOf("systemctl enable cron.service"),
    );
    expect(
      bootstrap.indexOf("systemctl start opencode-secrets.service"),
    ).toBeLessThan(
      bootstrap.indexOf(
        "if systemctl is-active --quiet opencode.service; then",
      ),
    );
    expect(bootstrap.indexOf("if ! wait_for_health")).toBeLessThan(
      bootstrap.indexOf("systemctl start caddy.service"),
    );
  });

  it("inlines the shared helper into bootstrap and installs it for update", () => {
    const bootstrap = extractBootstrap(script);
    const helper = extractInstalledFile(script, DEPLOYMENT.commonScriptPath);
    expect(bootstrap).toContain(helper);
    expect(bootstrap).not.toContain("__COMMON_HELPERS__");
    const inline = bootstrap.slice(0, bootstrap.indexOf("cat > "));
    expect(inline.match(/as_ubuntu\(\)/g)).toHaveLength(1);
    expect(inline.match(/opencode_version\(\)/g)).toHaveLength(1);
    expect(inline.match(/read_opencode_password\(\)/g)).toHaveLength(1);
    expect(inline.match(/wait_for_health\(\)/g)).toHaveLength(1);
    expect(script).toContain(
      `cat > ${DEPLOYMENT.commonScriptPath} <<'OPENCODE_FILE_EOF'`,
    );
  });

  it("compresses behind a stub that never overwrites its own executing file", () => {
    const compressed = compressUserData(script);
    const sizes = userDataSizes(compressed);
    expect(sizes.rawBytes).toBeLessThanOrEqual(USER_DATA_BUDGET_BYTES);
    expect(sizes.base64Bytes).toBeLessThanOrEqual(
      USER_DATA_ENCODED_BUDGET_BYTES,
    );
    const stub = compressed.match(
      /^#!\/bin\/sh\nset -eu\necho '([A-Za-z0-9+/=]+)' \| base64 -d \| gzip -dc > ([^\n]+)\nchmod 0700 ([^\n]+)\nexec \/bin\/sh ([^\n]+)\n$/,
    );
    expect(stub).not.toBeNull();
    const [stubPath, chmodPath, execPath] = [stub![2], stub![3], stub![4]];
    expect(stubPath).toBe("/usr/local/sbin/opencode-user-data.sh");
    expect(chmodPath).toBe(stubPath);
    expect(execPath).toBe(stubPath);
    const decodedWrapper = gunzipSync(Buffer.from(stub![1], "base64")).toString(
      "utf8",
    );
    const bootstrapTarget = decodedWrapper.match(
      /^#!\/bin\/sh\ncat > (\/usr\/local\/sbin\/[^ ]+) <<'OPENCODE_BOOTSTRAP_EOF'\n/,
    )?.[1];
    expect(bootstrapTarget).toBe("/usr/local/sbin/opencode-bootstrap.sh");
    expect(stubPath).not.toBe(bootstrapTarget);
    expect(decodedWrapper).toContain(
      "exec /bin/bash /usr/local/sbin/opencode-bootstrap.sh",
    );
    assertShellSyntax("sh", compressed);
  });

  it("rejects a compressed stub that exceeds the raw or encoded Lightsail budget", () => {
    const incompressible = randomBytes(20_000).toString("hex");
    expect(() => compressUserData(incompressible)).toThrow(
      /Compressed user data exceeds Lightsail budget: \d+ raw bytes \(limit 12288\) and \d+ base64 bytes \(limit 16384\)/,
    );
  });

  it("passes shell syntax checks for assets and rendered wrapper and bootstrap", () => {
    assertShellSyntax("bash", readAsset("bootstrap.sh"));
    assertShellSyntax("bash", readAsset("fetch-secrets.sh"));
    assertShellSyntax("bash", readAsset("update.sh"));
    assertShellSyntax("bash", readAsset("opencode-common.sh"));
    assertShellSyntax("bash", readAsset("backup-sync.sh"));
    assertShellSyntax("sh", script);
    assertShellSyntax("bash", extractBootstrap(script));
    assertShellSyntax(
      "bash",
      extractInstalledFile(script, "/opt/opencode/bin/update.sh"),
    );
    assertShellSyntax(
      "bash",
      extractInstalledFile(script, DEPLOYMENT.commonScriptPath),
    );
  });
});

describe("user data rendering invariants", () => {
  it("keeps Caddy auto and http output byte-identical", () => {
    const auto = renderFixture();
    expect(createHash("sha256").update(auto).digest("hex")).toBe(
      "b87a61f9758cd8a2456f0ba7771030c1aa55607f9a00c468dde8b8e03250c400",
    );
    const autoStub = compressUserData(auto);
    expect(Buffer.byteLength(autoStub, "utf8")).toBe(12005);
    expect(userDataSizes(autoStub)).toEqual({
      rawBytes: 12005,
      base64Bytes: 16008,
    });
    expect(createHash("sha256").update(autoStub).digest("hex")).toBe(
      "570ff7278fb29eaf78f85120d0b056f4f46ccda8e4066597ef4a0d2ef9b8f989",
    );
    const http = renderFixture({ tlsMode: "http" });
    expect(createHash("sha256").update(http).digest("hex")).toBe(
      "dd20f530d6d5f408fdbfedabb1026d8cb6424cc6bcfcdd0e257d660f4c799f61",
    );
    const httpStub = compressUserData(http);
    expect(Buffer.byteLength(httpStub, "utf8")).toBe(11965);
    expect(userDataSizes(httpStub)).toEqual({
      rawBytes: 11965,
      base64Bytes: 15956,
    });
  });

  it("substitutes tokens lazily so Caddy rendering needs no Tailscale config", () => {
    expect(TAILSCALE_FIXTURE.exposure).toBe("tailscale");
    const rendered = renderUserData({
      hostname: "test.example.com",
      bucketName: "opencode-lightsail-123456789012",
      region: "eu-west-2",
      opencodeVersion: "2.6.4",
      backupRetentionDays: 30,
      tlsMode: "auto",
      exposure: "caddy",
      tailscale: undefined,
    });
    expect(rendered).not.toContain("tailscale");
    expect(rendered).not.toContain("__TAILSCALE");
  });

  it("renders the Tailscale manifest selection with no Caddy artifacts", () => {
    const script = renderTailscaleFixture();
    const setup = extractInstalledFile(
      script,
      DEPLOYMENT.tailscaleSetupScriptPath,
    );
    const motd = extractInstalledFile(
      script,
      "/etc/update-motd.d/99-opencode-lightsail",
    );
    const bootstrap = extractBootstrap(script);

    expect(script).toContain(
      "cat > /opt/opencode/bin/tailscale-setup.sh <<'OPENCODE_FILE_EOF'",
    );
    expect(script).toContain("host=box.tail1234.ts.net");
    expect(script).toContain('B="opencode-lightsail-123456789012"');
    expect(script).toContain('R="eu-west-2"');
    expect(script).toContain('HOST="box.tail1234.ts.net"');
    expect(script).toContain('ACCESS="serve"');
    expect(script).toContain('PORT="443"');
    expect(script).not.toContain("/etc/caddy/Caddyfile");
    expect(script).not.toMatch(/caddy/i);
    expect(script).not.toContain("caddy.service");
    expect(
      script.match(/cat > \/etc\/update-motd\.d\/99-opencode-lightsail/g),
    ).toHaveLength(1);
    expect(script).not.toContain("tskey-auth-SENTINEL");
    expect(script.match(/__[A-Z_]+__/g) ?? []).toEqual([]);
    expect(setup).toContain(
      'K="tailscale/opencode-lightsail/tailscale-setup.sh"',
    );
    expect(setup).toContain("sha256sum");
    expect(setup).toContain("mktemp -d");
    expect(setup).toContain("chmod 0700");
    expect(setup).toContain('bash "$P" "$@"');
    expect(setup).not.toContain("fetch_auth_key");
    expect(setup).not.toContain("classify_live_state");
    expect(motd).toContain(
      '[ -f "${STATE}" ] && [ ! -L "${STATE}" ] && [ -O "${STATE}" ]',
    );
    expect(motd).toContain("timeout 3 tailscale serve status --json");
    expect(motd).toContain("Tailscale Serve not configured");
    expect(motd).not.toContain('source "/opt/opencode/bin/tailscale-setup.sh"');
    expect(motd).toContain('AUTH_OBJ="tailscale/opencode-lightsail/auth-key"');
    expect(motd).toContain(
      'SETUP_OBJ="tailscale/opencode-lightsail/tailscale-setup.sh"',
    );
    expect(motd).toContain('SETUP="/opt/opencode/bin/tailscale-setup.sh"');
    expect(motd).toContain(
      "aws s3 cp tailscale-setup.rendered.sh s3://%s/%s --region %s",
    );
    expect(motd).toContain("sudo %s apply");
    expect(motd).not.toMatch(/caddy/i);
    expect(bootstrap).toContain("host=box.tail1234.ts.net");
    expect(bootstrap).not.toContain("__HOSTNAME__");
    expect(bootstrap).not.toMatch(/caddy/i);
  });

  it("omits unknown auth-key context fields and sentinel secrets", () => {
    const values = {
      ...TAILSCALE_FIXTURE,
      tailscaleAuthKey: "tskey-auth-SENTINEL",
      sshPrivateKey: "sentinel-private-key",
    };
    const rendered = renderUserData(values);
    expect(rendered).not.toContain("tskey-auth-SENTINEL");
    expect(rendered).not.toContain("sentinel-private-key");
    expect(rendered).not.toContain("tailscaleAuthKey");
    expect(rendered).not.toMatch(/OPENCODE_PASSWORD=[0-9a-f]{16,}/);
  });

  it("orders Tailscale bootstrap health before cron before apply and logs failures", () => {
    const bootstrap = extractBootstrap(renderTailscaleFixture());
    const health = bootstrap.indexOf(
      'if ! wait_for_health "${OPENCODE_PASSWORD}"',
    );
    const cron = bootstrap.indexOf("systemctl enable cron.service");
    const apply = bootstrap.indexOf(
      "if ! /opt/opencode/bin/tailscale-setup.sh apply; then",
    );
    expect(health).toBeGreaterThanOrEqual(0);
    expect(cron).toBeGreaterThan(health);
    expect(apply).toBeGreaterThan(cron);
    expect(bootstrap).toContain(
      "systemctl status tailscaled.service --no-pager",
    );
    expect(bootstrap).toContain(
      "journalctl -u tailscaled.service -n 100 --no-pager",
    );
    expect(bootstrap).toContain("[bootstrap] tailscale failed");
    expect(bootstrap.indexOf("[bootstrap] complete")).toBeGreaterThan(apply);
    expect(bootstrap).not.toMatch(/caddy/i);
  });

  it("shares baseline bootstrap commands and keeps Caddy free of Tailscale", () => {
    const caddy = extractBootstrap(renderFixture());
    const tailscale = extractBootstrap(renderTailscaleFixture());
    const shared = [
      "SWAPFILE=/swapfile",
      "SWAP_SIZE=2G",
      'fallocate -l "${SWAP_SIZE}" "${SWAPFILE}"',
      'dd if=/dev/zero of="${SWAPFILE}" bs=1M count=2048 status=none',
      'swapon "${SWAPFILE}"',
      "/etc/fstab",
      "apt_get update -y",
      "apt_get install -y ca-certificates curl unzip openssl",
      "apt_get install -y git build-essential python3 jq ripgrep libstdc++6 libgcc-s1",
      "apt_get install -y sqlite3 cron",
      "apt_get install -y debian-keyring debian-archive-keyring apt-transport-https gnupg",
      "https://download.docker.com/linux/ubuntu/gpg",
      "https://cli.github.com/packages/githubcli-archive-keyring.gpg",
      "apt_get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin",
      "systemctl enable --now docker.service",
      "usermod -aG docker ubuntu",
      "apt_get install -y gh",
      "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip",
      "https://deb.nodesource.com/setup_24.x",
      "apt_get install -y nodejs",
      "npm install --global pnpm@11.24.0",
      "install -d -m 0755 /opt/opencode /opt/opencode/bin",
      "install -d -m 0700 /opt/opencode/backups",
      "/var/log/opencode-backup.log",
      "install -d -m 0755 -o ubuntu -g ubuntu /home/ubuntu/workspace",
      "chown ubuntu:ubuntu /home/ubuntu/workspace",
      "https://opencode.ai/v2/install",
      'as_ubuntu bash "${installer_tmp}" --version "2.6.4" --no-modify-path',
      "/home/ubuntu/.opencode/bin/opencode",
      "installed_version",
      "systemctl daemon-reload",
      "systemctl enable opencode-secrets.service",
      "systemctl start opencode-secrets.service",
      'as_ubuntu "${opencode_bin}" service set hostname 127.0.0.1',
      'as_ubuntu "${opencode_bin}" service set port 49374',
      'if ! wait_for_health "${OPENCODE_PASSWORD}"',
      "systemctl enable cron.service",
      "systemctl restart cron.service",
      "[bootstrap] start",
      "[bootstrap] complete",
    ];
    for (const snippet of shared) {
      expect(caddy).toContain(snippet);
      expect(tailscale).toContain(snippet);
    }
    expect(caddy).not.toMatch(/tailscale/i);
    expect(caddy).not.toContain("__TAILSCALE");
  });

  it("passes shell syntax checks for Tailscale assets and rendered files", () => {
    assertShellSyntax("bash", readAsset("bootstrap-tailscale.sh"));
    assertShellSyntax("bash", readAsset("motd-tailscale.sh"));
    assertShellSyntax("bash", readAsset("tailscale-setup.sh"));
    assertShellSyntax("bash", readAsset("tailscale-setup-wrapper.sh"));
    const script = renderTailscaleFixture();
    assertShellSyntax("sh", script);
    assertShellSyntax("bash", extractBootstrap(script));
    assertShellSyntax(
      "bash",
      extractInstalledFile(script, DEPLOYMENT.tailscaleSetupScriptPath),
    );
    assertShellSyntax(
      "bash",
      extractInstalledFile(script, "/etc/update-motd.d/99-opencode-lightsail"),
    );
    const funnel = renderTailscaleFixture({
      tailscale: {
        ...TAILSCALE_FIXTURE.tailscale!,
        access: "funnel",
        httpsPort: 8443,
      },
    });
    assertShellSyntax("sh", funnel);
    assertShellSyntax("bash", extractBootstrap(funnel));
  });

  it("keeps compressed user data within raw 12 KiB and outer base64 16 KiB budgets for every mode", () => {
    const fixtures = [
      renderFixture(),
      renderFixture({ tlsMode: "http" }),
      renderTailscaleFixture(),
      renderTailscaleFixture({
        tailscale: {
          ...TAILSCALE_FIXTURE.tailscale!,
          access: "funnel",
          httpsPort: 8443,
        },
      }),
      renderTailscaleFixture({
        tailscale: {
          ...TAILSCALE_FIXTURE.tailscale!,
          authKeyObject:
            "tailscale/custom-tailscale-instance-0123456789-abcdefghijklmnopqrstuv-xyz/auth-key",
          setupScriptObject:
            "tailscale/custom-tailscale-instance-0123456789-abcdefghijklmnopqrstuv-xyz/tailscale-setup.sh",
        },
      }),
    ];
    for (const raw of fixtures) {
      const compressed = compressUserData(raw);
      const sizes = userDataSizes(compressed);
      expect(sizes.rawBytes).toBeLessThanOrEqual(USER_DATA_BUDGET_BYTES);
      expect(sizes.base64Bytes).toBeLessThanOrEqual(
        USER_DATA_ENCODED_BUDGET_BYTES,
      );
      expect(compressed).toMatch(/^#!\/bin\/sh\nset -eu\n/);
    }
  });
});
