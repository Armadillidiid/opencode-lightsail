import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEPLOYMENT } from "../../lib/deployment/constants.ts";
import type { TailscaleConfig } from "../../lib/config/types.ts";
import {
  assertShellSyntax,
  extractInstalledFile,
  readAsset,
  renderFixture,
  renderTailscaleFixture,
  TAILSCALE_FIXTURE,
  TEST_DEPLOYMENT_ID,
} from "../helpers.ts";

const MOTD_TARGET = "/etc/update-motd.d/99-opencode-bazook";
const AUTH_PARAM = `/opencode-bazook/${TEST_DEPLOYMENT_ID}/tailscale-auth-key`;

describe("motd", () => {
  const script = renderFixture();
  const motd = extractInstalledFile(script, MOTD_TARGET);

  it("shows access details, live status, workspace, and pairing instructions", () => {
    expect(motd).toContain(`OPENCODE_BIN="${DEPLOYMENT.opencodeBin}"`);
    expect(motd).toContain(
      'OPENCODE_PASSWORD_FILE="/opt/opencode/secrets.env"',
    );
    expect(motd).toContain('OPENCODE_WORKSPACE="/home/ubuntu/workspace"');
    expect(motd).toContain('FALLBACK_VERSION="2.6.4"');
    expect(motd).toContain('TLS_MODE="auto"');
    expect(motd).toContain('HOSTNAME_VALUE="test.example.com"');
    expect(motd).toContain("OpenCode URL:");
    expect(motd).toContain("Server Password:");
    expect(motd).toContain("Service Status:");
    expect(motd).toContain("Workspace:");
    expect(motd).toContain("opencode.service");
    expect(motd).toContain("caddy.service");
    expect(motd).toContain("opencode pair --url");
    expect(motd).toContain("OPENCODE_PASSWORD='<server-password>'");
    expect(motd).toContain("https://%s");
    expect(motd).toContain("systemctl is-active");
  });

  it("reads the password at login and embeds no secret values", () => {
    expect(motd).toContain(
      "awk '/^OPENCODE_PASSWORD=/{sub(/^OPENCODE_PASSWORD=/, \"\"); print; exit}'",
    );
    expect(motd).not.toMatch(/OPENCODE_PASSWORD=[0-9a-f]{16,}/);
    expect(script).not.toMatch(/OPENCODE_PASSWORD=[0-9a-f]{16,}/);
    expect(motd).toContain("read_version");
    expect(motd).toContain("opencode_version");
  });

  it("uses the runtime public IP in http TLS mode and falls back to hostname", () => {
    const httpMotd = extractInstalledFile(
      renderFixture({ tlsMode: "http" }),
      MOTD_TARGET,
    );
    expect(httpMotd).toContain('TLS_MODE="http"');
    expect(httpMotd).toContain("http://169.254.169.254/latest/api/token");
    expect(httpMotd).toContain(
      "http://169.254.169.254/latest/meta-data/${path}",
    );
    expect(httpMotd).toContain("imdsv2_get public-ipv4");
    expect(httpMotd).toContain("X-aws-ec2-metadata-token");
    expect(httpMotd).toContain("http://%s");
    expect(httpMotd).toContain("printf 'http://%s' \"${HOSTNAME_VALUE}\"");
  });

  it("does not expand an asset into duplicated bootstrap content", () => {
    expect(
      script.match(/cat > \/etc\/update-motd\.d\/99-opencode-bazook/g),
    ).toHaveLength(1);
    expect(script.match(/MOTD%s  %sOpenCode %s%s/g)).toHaveLength(1);
  });

  it("passes shell syntax checks", () => {
    assertShellSyntax("bash", readAsset("motd"));
    assertShellSyntax("bash", motd);
  });
});

const tempDirs: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const runTailscaleMotd = (options: {
  tailscale?: Partial<TailscaleConfig>;
  state?: string;
  live?: string;
  password?: string;
}) => {
  const dir = tempDir("opencode-motd-");
  const ts: TailscaleConfig = {
    ...TAILSCALE_FIXTURE.tailscale!,
    ...options.tailscale,
  };
  const script = renderTailscaleFixture({
    tailscale: ts,
    exposure: "tailscale",
  });
  let motd = extractInstalledFile(script, MOTD_TARGET);
  const statePath = join(dir, "tailscale-serve.state");
  const secretsPath = join(dir, "secrets.env");
  const { hostname, access, httpsPort } = ts;
  const hostport = hostname + ":" + httpsPort;
  const state =
    options.state ??
    JSON.stringify({
      version: 1,
      hostname,
      hostport,
      port: httpsPort,
      access,
      target: "http://127.0.0.1:49374",
    });
  if (options.state !== "") writeFileSync(statePath, state);
  writeFileSync(
    secretsPath,
    "OPENCODE_PASSWORD=" + (options.password ?? "password123") + "\n",
  );
  motd = motd
    .replaceAll("/opt/opencode/tailscale-serve.state", statePath)
    .replaceAll("/opt/opencode/secrets.env", secretsPath);
  const live = options.live;
  const livePath = join(dir, "serve-status.json");
  if (live !== undefined) writeFileSync(livePath, live);
  const binDir = join(dir, "bin");
  mkdirSync(binDir);
  writeFileSync(
    join(binDir, "tailscale"),
    [
      "#!/bin/bash",
      'if [ "$1" = "serve" ] && [ "$2" = "status" ] && [ "$3" = "--json" ]; then',
      '  if [ -f "' + livePath + '" ]; then cat "' + livePath + '"; exit 0; fi',
      "  exit 1",
      "fi",
      "exit 1",
    ].join("\n") + "\n",
  );
  writeFileSync(join(binDir, "systemctl"), "#!/bin/bash\necho active\n");
  chmodSync(join(binDir, "tailscale"), 0o755);
  chmodSync(join(binDir, "systemctl"), 0o755);
  const motdPath = join(dir, "motd.sh");
  writeFileSync(motdPath, motd);
  const result = spawnSync("bash", [motdPath], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: binDir + ":" + (process.env.PATH ?? ""),
    },
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return { stdout: result.stdout, stderr: result.stderr, motd };
};

const liveFor = (
  hostport: string,
  options: { funnel?: boolean; proxy?: string } = {},
) =>
  JSON.stringify({
    Web: {
      [hostport]: {
        Handlers: {
          "/": { Proxy: options.proxy ?? "http://127.0.0.1:49374" },
        },
      },
    },
    TCP: { [hostport.split(":")[1]]: { HTTPS: true } },
    AllowFunnel: options.funnel ? { [hostport]: true } : {},
  });

describe("tailscale motd", () => {
  const script = renderTailscaleFixture();
  const motd = extractInstalledFile(script, MOTD_TARGET);

  it("reads the state file and live serve status only when visibility matches", () => {
    expect(motd).toContain('HOST="box.tail1234.ts.net"');
    expect(motd).toContain('PORT="443"');
    expect(motd).toContain('HOSTPORT="${HOST}:${PORT}"');
    expect(motd).toContain('[ -f "${STATE}" ]');
    expect(motd).toContain('[ ! -L "${STATE}" ]');
    expect(motd).toContain('[ -O "${STATE}" ]');
    expect(motd).toMatch(/\.version==1/);
    expect(motd).toMatch(/\.hostname==\$h/);
    expect(motd).toMatch(/\.hostport==\$hp/);
    expect(motd).toMatch(/\.port==\$p/);
    expect(motd).toMatch(/\.access==\$a/);
    expect(motd).toMatch(/\.target==\$t/);
    expect(motd).toContain("(.Web//{})");
    expect(motd).toContain("(.TCP//{})");
    expect(motd).toContain("(.AllowFunnel//{})");
    expect(motd).toContain("timeout 3 tailscale serve status --json");
    expect(motd).toContain('endswith(":"+$p)');
    expect(motd).toContain('$a=="serve" and $f[$h]!=true');
    expect(motd).toContain('$a=="funnel" and $f[$h]==true');
    expect(motd).not.toContain('source "/opt/opencode/bin/tailscale-setup.sh"');
    expect(motd).not.toContain("source /opt/opencode/bin/tailscale-setup.sh");
    expect(motd).toContain("systemctl is-active");
    expect(motd).toContain('URL+=":${PORT}"');
    expect(motd).toContain("OPENCODE_PASSWORD='<server-password>'");
    expect(motd).toContain("opencode pair --url");
    expect(motd).toContain(`AUTH_PARAM="${AUTH_PARAM}"`);
    expect(motd).toContain('TAG="tag:opencode-bazook"');
    expect(motd).not.toContain("AUTH_OBJ");
    expect(motd).not.toContain("SETUP_OBJ");
    expect(motd).not.toContain("s3://");
    expect(motd).not.toContain("aws s3");
  });

  it("uses the original colorful MOTD palette, banner, and headings", () => {
    expect(motd).toContain("ESC=\"$(printf '\\033')\"");
    expect(motd).toContain('RESET="${ESC}[0m"');
    expect(motd).toContain('BOLD="${ESC}[1m"');
    expect(motd).toContain('CYAN="${ESC}[36m"');
    expect(motd).toContain('YELLOW="${ESC}[33m"');
    expect(motd).toContain('BLUE="${ESC}[94m"');
    expect(motd).toContain('GREEN="${ESC}[92m"');
    expect(motd).toContain('MAGENTA="${ESC}[35m"');
    expect(motd).toContain('RED="${ESC}[91m"');
    expect(motd).toContain(
      "+--------------------------------------------------------------+",
    );
    expect(motd).toContain("OpenCode Server Access");
    expect(motd).toContain("MOTD%s  %sOpenCode %s%s");
    expect(motd).toContain("OpenCode URL:");
    expect(motd).toContain("Server Password:");
    expect(motd).toContain("Service Status:");
    expect(motd).toContain("Workspace:");
    expect(motd).toContain("Device Pairing");
    expect(motd).toContain("opencode pair --url");
  });

  it("reads the password at login and embeds no secret values", () => {
    expect(motd).toContain(
      "awk '/^OPENCODE_PASSWORD=/{sub(/^OPENCODE_PASSWORD=/, \"\"); print; exit}'",
    );
    expect(motd).not.toMatch(/OPENCODE_PASSWORD=[0-9a-f]{16,}/);
    expect(motd).not.toContain("tskey-auth-SENTINEL");
    expect(motd).not.toMatch(/caddy/i);
    expect(motd).not.toContain("Caddyfile");
  });

  it("prints auth-key parameter and apply instructions without a dead URL when unconfigured", () => {
    const result = runTailscaleMotd({ state: "" });
    expect(result.stdout).toContain("Tailscale Serve not configured");
    expect(result.stdout).not.toContain("render setup:");
    expect(result.stdout).not.toContain("tailscale-setup.rendered.sh");
    expect(result.stdout).toContain(
      `aws ssm put-parameter --overwrite --name ${AUTH_PARAM} --type SecureString --value file://tailscale-auth.key --region eu-west-2`,
    );
    expect(result.stdout).toContain("Tailscale node tag: tag:opencode-bazook");
    expect(result.stdout).not.toContain("s3://");
    expect(result.stdout).not.toContain("aws s3");
    expect(result.stdout).toContain(
      "sudo /opt/opencode/bin/tailscale-setup.sh apply",
    );
    expect(result.stdout).not.toContain("https://");
    expect(result.stdout).not.toContain("OpenCode URL:");
    expect(result.stdout).not.toContain("WARNING:");
    expect(result.stdout).toContain("password123");
    expect(result.stdout).toContain("\u001b[33mTailscale Serve not configured");
  });

  it("prints the configured URL with a non-443 port and pairing commands", () => {
    const hostname = "box.tail1234.ts.net";
    const hostport = hostname + ":8443";
    const result = runTailscaleMotd({
      tailscale: { access: "serve", httpsPort: 8443 },
      live: liveFor(hostport),
    });
    expect(result.stdout).toContain("https://box.tail1234.ts.net:8443");
    expect(result.stdout).toContain("OpenCode URL:");
    expect(result.stdout).toContain(
      "opencode pair --url https://box.tail1234.ts.net:8443",
    );
    expect(result.stdout).toContain(
      "OPENCODE_PASSWORD='<server-password>' opencode --server https://box.tail1234.ts.net:8443",
    );
    expect(result.stdout).not.toContain("Tailscale Serve not configured");
    expect(result.stdout).not.toContain("WARNING:");
    expect(result.stdout).toContain(
      "\u001b[94mhttps://box.tail1234.ts.net:8443\u001b[0m",
    );
  });

  it("matches the original colorful MOTD style with ANSI escapes and headings", () => {
    const hostname = "box.tail1234.ts.net";
    const result = runTailscaleMotd({ live: liveFor(hostname + ":443") });
    expect(result.stdout).toContain("\u001b[1m\u001b[36mMOTD\u001b[0m");
    expect(result.stdout).toContain("\u001b[35mOpenCode 2.6.4\u001b[0m");
    expect(result.stdout).toContain(
      "\u001b[36m+--------------------------------------------------------------+\u001b[0m",
    );
    expect(result.stdout).toContain("OpenCode Server Access");
    expect(result.stdout).toContain("\u001b[33mOpenCode URL:\u001b[0m");
    expect(result.stdout).toContain("\u001b[33mServer Password:\u001b[0m");
    expect(result.stdout).toContain("\u001b[33mService Status:\u001b[0m");
    expect(result.stdout).toContain("\u001b[33mWorkspace:\u001b[0m");
    expect(result.stdout).toContain("\u001b[33mDevice Pairing\u001b[0m");
    expect(result.stdout).toContain("\u001b[92mactive\u001b[0m");
    expect(result.stdout).toContain(
      "    \u001b[94mhttps://box.tail1234.ts.net\u001b[0m",
    );
    expect(result.stdout).toContain(
      "   \u001b[92mopencode pair --url https://box.tail1234.ts.net\u001b[0m",
    );
  });

  it("prints the Funnel warning only when configured funnel and live visibility allow it", () => {
    const hostname = "box.tail1234.ts.net";
    const hostport = hostname + ":443";
    const allowed = runTailscaleMotd({
      tailscale: { access: "funnel", httpsPort: 443 },
      live: liveFor(hostport, { funnel: true }),
    });
    expect(allowed.stdout).toContain("https://box.tail1234.ts.net");
    expect(allowed.stdout).toContain(
      "WARNING: Tailscale Funnel is public; anyone with the URL can reach OpenCode.",
    );
    expect(allowed.stdout).not.toContain("Tailscale Serve not configured");

    const notAllowed = runTailscaleMotd({
      tailscale: { access: "funnel", httpsPort: 443 },
      live: liveFor(hostport, { funnel: false }),
    });
    expect(notAllowed.stdout).toContain("Tailscale Serve not configured");
    expect(notAllowed.stdout).not.toContain("WARNING:");
    expect(notAllowed.stdout).not.toContain("https://");
  });

  it("hides the URL when state, handler, or visibility does not match", () => {
    const hostname = "box.tail1234.ts.net";
    const hostport = hostname + ":443";
    const wrongState = runTailscaleMotd({
      state: JSON.stringify({
        version: 1,
        hostname,
        hostport,
        port: 443,
        access: "funnel",
        target: "http://127.0.0.1:49374",
      }),
      live: liveFor(hostport),
    });
    expect(wrongState.stdout).toContain("Tailscale Serve not configured");
    expect(wrongState.stdout).not.toContain("https://");

    const driftedHandler = runTailscaleMotd({
      live: liveFor(hostport, { proxy: "http://127.0.0.1:9999" }),
    });
    expect(driftedHandler.stdout).toContain("Tailscale Serve not configured");
    expect(driftedHandler.stdout).not.toContain("https://");

    const publicServe = runTailscaleMotd({
      live: liveFor(hostport, { funnel: true }),
    });
    expect(publicServe.stdout).toContain("Tailscale Serve not configured");
    expect(publicServe.stdout).not.toContain("WARNING:");
    expect(publicServe.stdout).not.toContain("https://");

    const foreignListener = runTailscaleMotd({
      live: JSON.stringify({
        Web: {
          [hostport]: {
            Handlers: { "/": { Proxy: "http://127.0.0.1:49374" } },
          },
          "other.tail1234.ts.net:443": {
            Handlers: { "/": { Proxy: "http://127.0.0.1:49374" } },
          },
        },
        TCP: { "443": { HTTPS: true } },
        AllowFunnel: {},
      }),
    });
    expect(foreignListener.stdout).toContain("Tailscale Serve not configured");
    expect(foreignListener.stdout).not.toContain("https://");

    const tcpWithoutTls = runTailscaleMotd({
      live: JSON.stringify({
        Web: {
          [hostport]: {
            Handlers: { "/": { Proxy: "http://127.0.0.1:49374" } },
          },
        },
        TCP: { "443": { HTTPS: false } },
        AllowFunnel: {},
      }),
    });
    expect(tcpWithoutTls.stdout).toContain("Tailscale Serve not configured");
    expect(tcpWithoutTls.stdout).not.toContain("https://");
  });

  it("requires live AllowFunnel to be boolean true before showing a Funnel URL", () => {
    const hostname = "box.tail1234.ts.net";
    const hostport = hostname + ":443";
    const live = JSON.stringify({
      Web: {
        [hostport]: {
          Handlers: { "/": { Proxy: "http://127.0.0.1:49374" } },
        },
      },
      TCP: { "443": { HTTPS: true } },
      AllowFunnel: { [hostport]: "false" },
    });
    const result = runTailscaleMotd({
      tailscale: { access: "funnel", httpsPort: 443 },
      live,
    });
    expect(result.stdout).toContain("Tailscale Serve not configured");
    expect(result.stdout).not.toContain("WARNING:");
    expect(result.stdout).not.toContain("https://");
  });

  it("passes shell syntax checks for the asset and rendered script", () => {
    assertShellSyntax("bash", readAsset("motd-tailscale.sh"));
    assertShellSyntax("bash", motd);
  });
});
