import { describe, expect, it } from "vitest";
import { DEPLOYMENT } from "../../lib/deployment/constants.ts";
import {
  MAX_USER_DATA_ENCODED_BYTES,
  MAX_USER_DATA_RAW_BYTES,
} from "../../lib/user-data/constants.ts";
import { renderTailscaleSetupScript } from "../../lib/user-data/render.ts";
import { renderUserDataStub } from "../../lib/user-data/stub.ts";
import {
  assertShellSyntax,
  extractBootstrap,
  extractInstalledFile,
  readAsset,
  renderFixture,
  renderStubFixture,
  renderTailscaleFixture,
  STUB_ASSET_FIXTURE,
  TAILSCALE_FIXTURE,
  TEST_BUCKET_NAME,
  TEST_SECRETS_PARAMETER_NAME,
  TEST_STACK_NAME,
  TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
  USER_DATA_BUDGET_BYTES,
  USER_DATA_ENCODED_BUDGET_BYTES,
  userDataSizes,
} from "../helpers.ts";

describe("renderBootstrap", () => {
  const script = renderFixture();

  it("renders a standalone bash bootstrap with no Lightsail sh wrapper or compression stub", () => {
    expect(script.startsWith("#!/bin/bash\n")).toBe(true);
    expect(script).toContain("set -euo pipefail");
    expect(script).not.toContain("#!/bin/sh");
    expect(script).not.toContain("wrapForLightsail");
    expect(script).not.toContain("opencode-user-data.sh");
    expect(script).not.toContain("gzip -dc");
    expect(script).not.toContain("base64 -d");
    expect(script).not.toContain("OPENCODE_BOOTSTRAP_EOF");
    expect(script).not.toContain(
      "exec /bin/bash /usr/local/sbin/opencode-bootstrap.sh",
    );
  });

  it("substitutes the hostname, bucket, secrets parameter, region, and OpenCode version", () => {
    expect(script).toContain("host=test.example.com");
    expect(script).toContain(`BUCKET="${TEST_BUCKET_NAME}"`);
    expect(script).toContain(`PARAMETER_NAME="${TEST_SECRETS_PARAMETER_NAME}"`);
    expect(script).toContain('REGION="eu-west-2"');
    expect(script).toContain('--version "2.6.4"');
    expect(script).not.toContain("__HOSTNAME__");
    expect(script).not.toContain("__BUCKET__");
    expect(script).not.toContain("__SECRETS_PARAMETER_NAME__");
    expect(script).not.toContain("__REGION__");
    expect(script).not.toContain("__OPENCODE_VERSION__");
  });

  it("supports an overridden OpenCode version and backup retention", () => {
    const custom = renderFixture({
      opencodeVersion: "2.7.0",
      backupRetentionDays: 7,
    });
    expect(custom).toContain('--version "2.7.0"');
    expect(custom).not.toContain('--version "2.6.4"');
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
    expect(script).toContain("aws ssm get-parameter");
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
    expect(script).toContain("/etc/update-motd.d/99-opencode-bazook");
  });

  it("ensures SSM agent and AWS CLI v2 even if the stub installed CLI v1", () => {
    expect(script).toContain(
      "if ! systemctl is-active --quiet amazon-ssm-agent.service 2>/dev/null; then",
    );
    expect(script).toContain("apt_get install -y amazon-ssm-agent");
    expect(script).toContain("systemctl enable --now amazon-ssm-agent.service");
    expect(script).toContain("aws_cli_major_version()");
    expect(script).toContain(
      "sed -n 's/^aws-cli\\/\\([0-9][0-9]*\\)\\..*/\\1/p' | head -n1",
    );
    expect(script).toContain('[ "$(aws_cli_major_version)" != "2" ]');
    expect(script).toContain('"${awscli_tmp}/aws/install" --update');
    expect(script).not.toContain('"${awscli_tmp}/aws/install --update"');
    expect(script).toContain("AWS CLI v2 installation failed");
    expect(script).not.toMatch(/apt_get install[^\n]*\bawscli\b/);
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

  it("logs bootstrap output, installs AWS CLI v2 prerequisites, and starts the secrets unit", () => {
    expect(script).toContain(
      "exec > >(tee -a /var/log/opencode-bootstrap.log) 2>&1",
    );
    expect(script).toContain(
      "apt_get install -y ca-certificates curl unzip openssl",
    );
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

  it("renders a oneshot secrets unit that reads from SSM Parameter Store", () => {
    expect(script).toContain(
      [
        "[Unit]",
        "Description=Fetch or create OpenCode secrets from the SSM Parameter Store",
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
    expect(script).not.toContain("Lightsail bucket");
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

  it("signals CloudFormation readiness with scoped stack and region values", () => {
    const bootstrap = extractBootstrap(script);
    expect(bootstrap).toContain(`BOOTSTRAP_STACK_NAME="${TEST_STACK_NAME}"`);
    expect(bootstrap).toContain('BOOTSTRAP_REGION="eu-west-2"');
    expect(bootstrap).toContain("bootstrap_signal_install_trap()");
    expect(bootstrap).toContain("bootstrap_signal_on_exit()");
    expect(bootstrap).toContain("bootstrap_signal_resource()");
    expect(bootstrap).toContain("bootstrap_signal_resolve_target()");
    expect(bootstrap).toContain("bootstrap_signal_instance_id()");
    expect(bootstrap).toContain("http://169.254.169.254/latest/api/token");
    expect(bootstrap).toContain(
      "http://169.254.169.254/latest/meta-data/instance-id",
    );
    expect(bootstrap).toContain("aws cloudformation list-stack-resources");
    expect(bootstrap).toContain("aws cloudformation signal-resource");
    expect(bootstrap).toContain("--unique-id");
    expect(bootstrap).toContain("--status");
    expect(bootstrap).toContain("bootstrap_signal_resource SUCCESS");
    expect(bootstrap).toContain("bootstrap_signal_resource FAILURE");
    expect(bootstrap).toContain("trap 'bootstrap_signal_on_exit' EXIT");
    expect(
      bootstrap.indexOf("# CloudFormation creation-policy signaling"),
    ).toBeGreaterThan(-1);
    expect(bootstrap.indexOf("bootstrap_signal_install_trap")).toBeGreaterThan(
      bootstrap.indexOf("bootstrap_signal_on_exit()"),
    );
    expect(bootstrap.indexOf("bootstrap_signal_install_trap")).toBeLessThan(
      bootstrap.indexOf('echo "[bootstrap] configuring persistent swap"'),
    );
    expect(bootstrap).not.toContain("__STACK_NAME__");
    expect(readAsset("opencode-common.sh")).not.toContain("bootstrap_signal_");
    expect(
      extractInstalledFile(script, DEPLOYMENT.commonScriptPath),
    ).not.toContain("bootstrap_signal_");
  });

  it("passes shell syntax checks for assets and rendered bootstrap", () => {
    assertShellSyntax("bash", readAsset("bootstrap.sh"));
    assertShellSyntax("bash", readAsset("user-data-stub.sh"));
    assertShellSyntax("bash", readAsset("cloudformation-signal.sh"));
    assertShellSyntax("bash", readAsset("fetch-secrets.sh"));
    assertShellSyntax("bash", readAsset("update.sh"));
    assertShellSyntax("bash", readAsset("opencode-common.sh"));
    assertShellSyntax("bash", readAsset("backup-sync.sh"));
    assertShellSyntax("bash", readAsset("motd"));
    assertShellSyntax("bash", script);
    assertShellSyntax("bash", extractBootstrap(script));
    assertShellSyntax(
      "bash",
      extractInstalledFile(script, "/opt/opencode/bin/update.sh"),
    );
    assertShellSyntax(
      "bash",
      extractInstalledFile(script, DEPLOYMENT.commonScriptPath),
    );
    assertShellSyntax(
      "bash",
      extractInstalledFile(script, "/opt/opencode/bin/fetch-secrets.sh"),
    );
  });
});

describe("renderBootstrap tailscale exposure", () => {
  const script = renderTailscaleFixture();
  const setup = extractInstalledFile(
    script,
    "/opt/opencode/bin/tailscale-setup.sh",
  );

  it("selects bootstrap-tailscale.sh and omits Caddy installation and configuration", () => {
    expect(script).toContain("host=box.tail1234.ts.net");
    expect(script).not.toContain("host=test.example.com");
    expect(script).not.toMatch(/caddy/i);
    expect(script).not.toContain("/etc/caddy/Caddyfile");
    expect(script).not.toContain("cat > /etc/caddy/Caddyfile");
    expect(script).not.toContain("apt_get install -y caddy");
    expect(script).not.toContain("systemctl start caddy.service");
    expect(script).not.toContain(
      "cat > /etc/update-motd.d/99-opencode-bazook <<'OPENCODE_FILE_EOF'\n#!/bin/bash\n# Login MOTD",
    );
  });

  it("installs the rendered full Tailscale setup script at the deployment path with mode 0750", () => {
    expect(script).toContain(
      "cat > /opt/opencode/bin/tailscale-setup.sh <<'OPENCODE_FILE_EOF'",
    );
    expect(script).toContain("chmod 0750 /opt/opencode/bin/tailscale-setup.sh");
    expect(setup).toBe(renderTailscaleSetupScript(TAILSCALE_FIXTURE).trimEnd());
    expect(setup).toContain('R="eu-west-2"');
    expect(setup).toContain(`K="${TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME}"`);
    expect(setup).toContain('H="box.tail1234.ts.net"');
    expect(setup).toContain('A="serve"');
    expect(setup).toContain('P="443"');
    expect(setup).toContain('W="/opt/opencode/bin/tailscale-setup.sh"');
    expect(setup).toContain('--advertise-tags="tag:opencode-bazook"');
    expect(setup).toContain('index("tag:opencode-bazook")');
    expect(setup).not.toContain("__BUCKET__");
    expect(setup.match(/__[A-Z_]+__/g) ?? []).toEqual([]);
    expect(setup).not.toMatch(/aws s3|head-object|set-resource-access|loader/i);
    assertShellSyntax("bash", setup);
  });

  it("installs the Tailscale MOTD only and keeps no Caddy MOTD", () => {
    expect(
      script.match(/cat > \/etc\/update-motd\.d\/99-opencode-bazook/g),
    ).toHaveLength(1);
    const motd = extractInstalledFile(
      script,
      "/etc/update-motd.d/99-opencode-bazook",
    );
    expect(motd).toContain(
      `AUTH_PARAM="${TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME}"`,
    );
    expect(motd).toContain('TAG="tag:opencode-bazook"');
    expect(motd).not.toContain("caddy.service");
  });

  it("runs the installed setup script after cron and retains tailscaled diagnostics", () => {
    const cron = script.indexOf("systemctl restart cron.service");
    const apply = script.indexOf("/opt/opencode/bin/tailscale-setup.sh apply");
    expect(cron).toBeGreaterThanOrEqual(0);
    expect(apply).toBeGreaterThan(cron);
    expect(script).toContain("systemctl status tailscaled.service --no-pager");
    expect(script).toContain(
      "journalctl -u tailscaled.service -n 100 --no-pager",
    );
    expect(script).toContain("[bootstrap] tailscale failed");
  });

  it("installs the CloudFormation readiness trap in the Tailscale bootstrap", () => {
    const bootstrap = extractBootstrap(script);
    expect(bootstrap).toContain(`BOOTSTRAP_STACK_NAME="${TEST_STACK_NAME}"`);
    expect(bootstrap).toContain('BOOTSTRAP_REGION="eu-west-2"');
    expect(bootstrap).toContain("bootstrap_signal_install_trap()");
    expect(bootstrap).toContain("bootstrap_signal_resource SUCCESS");
    expect(bootstrap).toContain("bootstrap_signal_resource FAILURE");
    expect(bootstrap).toContain("aws cloudformation signal-resource");
    expect(bootstrap.indexOf("bootstrap_signal_install_trap")).toBeGreaterThan(
      bootstrap.indexOf("bootstrap_signal_on_exit()"),
    );
    expect(bootstrap.indexOf("bootstrap_signal_install_trap")).toBeLessThan(
      bootstrap.indexOf("SWAPFILE=/swapfile"),
    );
    expect(bootstrap).toContain("[bootstrap] complete");
  });

  it("contains no loader wrapper or bucket hash concepts and leaves no tokens", () => {
    expect(script).not.toContain("tailscale-setup-wrapper");
    expect(script).not.toContain("TAILSCALE_SETUP_SCRIPT_SHA256");
    expect(script).not.toContain("TAILSCALE_AUTH_KEY_OBJECT");
    expect(script).not.toContain("TAILSCALE_SETUP_SCRIPT_OBJECT");
    expect(script.match(/__[A-Z_]+__/g) ?? []).toEqual([]);
    assertShellSyntax("bash", script);
  });

  it("does not install Tailscale setup or MOTD in Caddy exposure", () => {
    const caddy = renderFixture();
    expect(caddy).not.toContain("cat > /opt/opencode/bin/tailscale-setup.sh");
    expect(caddy).not.toContain("tailscale-setup.sh apply");
    expect(caddy).not.toContain("tailscaled.service");
    expect(caddy).not.toContain("tailscale-setup-wrapper");
  });
});

describe("renderUserDataStub", () => {
  const stub = renderStubFixture();

  it("is a tiny bash stub that downloads and verifies the bootstrap asset", () => {
    expect(stub.startsWith("#!/bin/bash\n")).toBe(true);
    expect(stub).toContain(
      'BOOTSTRAP_PATH="/usr/local/sbin/opencode-bootstrap.sh"',
    );
    expect(stub).toContain(
      'BOOTSTRAP_SHA256="' + STUB_ASSET_FIXTURE.sha256 + '"',
    );
    expect(stub).toContain(
      'BOOTSTRAP_URI="s3://cdk-assets-bucket/bootstrap-asset-hash.sh"',
    );
    expect(stub).toContain(
      'aws s3 cp "${BOOTSTRAP_URI}" "${BOOTSTRAP_PATH}" --region "eu-west-2" --only-show-errors',
    );
    expect(stub).toContain("sha256sum");
    expect(stub).toContain(
      'if [ "${actual_sha256}" != "${BOOTSTRAP_SHA256}" ]; then',
    );
    expect(stub).toContain("bootstrap asset checksum mismatch");
    expect(stub).toContain('chmod 0700 "${BOOTSTRAP_PATH}"');
    expect(stub).toContain('exec /bin/bash "${BOOTSTRAP_PATH}"');
    expect(stub).not.toContain("AWS_ACCESS_KEY_ID");
    expect(stub).not.toContain("AWS_SECRET_ACCESS_KEY");
    expect(stub).not.toContain("tskey-auth");
    expect(stub).not.toMatch(/OPENCODE_PASSWORD=[0-9a-f]{16,}/);
    expect(stub).not.toMatch(/__[A-Z_]+__/g);
  });

  it("ensures SSM agent and installs AWS CLI v2 before downloading", () => {
    expect(stub).toContain("amazon-ssm-agent");
    expect(stub).toContain("apt-get install -y amazon-ssm-agent");
    expect(stub).toContain("systemctl enable --now amazon-ssm-agent.service");
    expect(stub).not.toContain("apt-get install -y awscli");
    expect(stub).not.toMatch(/apt-get install[^\n]*\bawscli\b/);
    expect(stub).toContain("aws_cli_major_version()");
    expect(stub).toContain(
      "sed -n 's/^aws-cli\\/\\([0-9][0-9]*\\)\\..*/\\1/p' | head -n1",
    );
    expect(stub).toContain(
      'if ! command -v aws >/dev/null 2>&1 || [ "$(aws_cli_major_version)" != "2" ]; then',
    );
    expect(stub).toContain("apt-get install -y ca-certificates curl unzip");
    expect(stub).toContain(
      "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip",
    );
    expect(stub).toContain("unzip -q");
    expect(stub).toContain('"${awscli_tmp}/aws/install" --update');
    expect(stub).not.toContain('"${awscli_tmp}/aws/install --update"');
    expect(stub).toContain('rm -rf "${awscli_tmp}"');
    expect(stub).toContain("AWS CLI v2 installation failed");
    const prereqInstall = stub.indexOf(
      "apt-get install -y ca-certificates curl unzip",
    );
    const download = stub.indexOf(
      "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip",
    );
    const install = stub.indexOf('"${awscli_tmp}/aws/install" --update');
    const assetCopy = stub.indexOf("aws s3 cp");
    expect(prereqInstall).toBeGreaterThanOrEqual(0);
    expect(prereqInstall).toBeLessThan(download);
    expect(download).toBeLessThan(install);
    expect(install).toBeLessThan(assetCopy);
    expect(stub.indexOf("ensure_ssm_agent")).toBeLessThan(assetCopy);
  });

  it("signals user-data download and checksum failures after AWS CLI is available", () => {
    expect(stub).toContain(`BOOTSTRAP_STACK_NAME="${TEST_STACK_NAME}"`);
    expect(stub).toContain('BOOTSTRAP_REGION="eu-west-2"');
    expect(stub).toContain("signal_user_data_failure()");
    expect(stub).toContain("aws cloudformation list-stack-resources");
    expect(stub).toContain("aws cloudformation signal-resource");
    expect(stub).toContain("--status");
    expect(stub).toContain("bootstrap_signal_resource FAILURE");
    expect(stub).toContain(
      "http://169.254.169.254/latest/meta-data/instance-id",
    );
    const definition = stub.indexOf("signal_user_data_failure()");
    const download = stub.indexOf("aws s3 cp");
    const checksum = stub.indexOf("bootstrap asset checksum mismatch");
    expect(definition).toBeGreaterThanOrEqual(0);
    expect(download).toBeGreaterThan(definition);
    expect(checksum).toBeGreaterThan(download);
    expect(stub.slice(download, checksum)).toContain(
      "signal_user_data_failure",
    );
    expect(stub.slice(checksum)).toContain("signal_user_data_failure");
  });

  it("supports an optional expected SHA-256", () => {
    const withoutSha = renderStubFixture({}, { sha256: undefined });
    expect(withoutSha).toContain('BOOTSTRAP_SHA256=""');
    expect(withoutSha).toContain('if [ -n "${BOOTSTRAP_SHA256}" ]; then');
  });

  it("stays well under the EC2 16 KiB raw and base64 budgets", () => {
    const sizes = userDataSizes(stub);
    expect(sizes.rawBytes).toBeLessThan(USER_DATA_BUDGET_BYTES);
    expect(sizes.base64Bytes).toBeLessThan(USER_DATA_ENCODED_BUDGET_BYTES);
    expect(sizes.rawBytes).toBeLessThan(5 * 1024);
    expect(MAX_USER_DATA_RAW_BYTES).toBe(16 * 1024);
    expect(MAX_USER_DATA_ENCODED_BYTES).toBe(16 * 1024);
  });

  it("rejects a stub exceeding the EC2 budget", () => {
    expect(() =>
      renderUserDataStub(
        {
          stackName: TEST_STACK_NAME,
          hostname: "test.example.com",
          bucketName: TEST_BUCKET_NAME,
          secretsParameterName: TEST_SECRETS_PARAMETER_NAME,
          region: "eu-west-2",
          opencodeVersion: "2.6.4",
          backupRetentionDays: 30,
          tlsMode: "auto",
          exposure: "caddy",
          tailscale: undefined,
        },
        {
          bucket: "b".repeat(20_000),
          key: "k".repeat(20_000),
        },
      ),
    ).toThrow(/User-data stub exceeds EC2 budget/);
  });

  it("passes bash syntax checks and has no embedded secrets or old compression stub", () => {
    assertShellSyntax("bash", stub);
    expect(stub).not.toContain("gzip -dc");
    expect(stub).not.toContain("opencode-user-data.sh");
    expect(stub).not.toContain("LightSail");
  });
});
