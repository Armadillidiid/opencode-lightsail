import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { renderTailscaleSetupScript } from "../../lib/user-data/render.ts";
import { assertShellSyntax, readAsset, TAILSCALE_FIXTURE } from "../helpers.ts";

const setup = renderTailscaleSetupScript(TAILSCALE_FIXTURE);
const asset = readAsset("tailscale-setup.sh");
const tempDir = mkdtempSync(join(tmpdir(), "opencode-tailscale-test-"));
const setupPath = join(tempDir, "tailscale-setup.sh");
writeFileSync(setupPath, setup);
afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

const shellQuote = (value: string): string =>
  "'" + value.replaceAll("'", "'\\''") + "'";

const run = (command: string) =>
  spawnSync(
    "bash",
    ["-c", "source " + JSON.stringify(setupPath) + "\n" + command],
    { encoding: "utf8" },
  );

const output = (command: string): string => {
  const result = run(command);
  expect({ status: result.status, stderr: result.stderr }).toEqual({
    status: 0,
    stderr: "",
  });
  return result.stdout.trimEnd();
};

const statusOf = (command: string): number => run(command).status ?? 1;

const expectFailure = (command: string): void => {
  expect(statusOf(command)).not.toBe(0);
};

const invoke = (fn: string, args: string[]): string =>
  output([fn, ...args.map(shellQuote)].join(" "));

const invokeStatus = (fn: string, args: string[]): number =>
  statusOf([fn, ...args.map(shellQuote)].join(" "));

const HOST = "box.tail1234.ts.net";
const PORT = "443";
const HOSTPORT = HOST + ":" + PORT;
const TARGET = "http://127.0.0.1:49374";

const exactHandler = (proxy = TARGET) => ({ "/": { Proxy: proxy } });
const exactWeb = (proxy = TARGET, handlers?: unknown) => ({
  [HOSTPORT]: { Handlers: handlers ?? exactHandler(proxy) },
});
const tcpOk = { [PORT]: { HTTPS: true } };

const stateJson = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    Web: {},
    TCP: {},
    AllowFunnel: {},
    ...overrides,
  });

const stateFileFixture = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    version: 1,
    hostname: HOST,
    hostport: HOSTPORT,
    port: 443,
    access: "serve",
    target: TARGET,
    ...overrides,
  });

const classifyLive = (
  live: string,
  access: "serve" | "funnel" = "serve",
): string =>
  invoke("classify_live_state", [live, HOSTPORT, PORT, TARGET, access]);

const classifyRemove = (
  live: string,
  access: "serve" | "funnel" = "serve",
): string =>
  invoke("classify_remove_state", [live, HOSTPORT, PORT, TARGET, access]);

describe("tailscale-setup.sh static contract", () => {
  it("passes shell syntax checks for raw and rendered assets", () => {
    assertShellSyntax("bash", asset);
    assertShellSyntax("bash", setup);
  });

  it("keeps jq object construction compatible with jq 1.7", () => {
    // jq 1.7 requires parentheses around // alternatives used as object values.
    expect(setup).toContain(
      "{Web:(.Web//{}),TCP:(.TCP//{}),AllowFunnel:(.AllowFunnel//{})}",
    );
    for (const source of [asset, setup, readAsset("motd-tailscale.sh")]) {
      expect(source).not.toMatch(
        /\{[^}\n]*\b[A-Za-z_][A-Za-z0-9_]*:\.[A-Za-z_][A-Za-z0-9_]*\/\//,
      );
    }
  });

  it("renders the configured script without residual tokens", () => {
    expect(setup).toContain('R="eu-west-2"');
    expect(setup).toContain(
      'K="/opencode-bazook/opencode-bazook/tailscale-auth-key"',
    );
    expect(setup).toContain('H="box.tail1234.ts.net"');
    expect(setup).toContain('A="serve"');
    expect(setup).toContain('P="443"');
    expect(setup).toContain('W="/opt/opencode/bin/tailscale-setup.sh"');
    expect(setup.match(/__[A-Z_]+__/g) ?? []).toEqual([]);
    expect(setup).not.toContain("__BUCKET__");
    expect(createHash("sha256").update(setup, "utf8").digest("hex")).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("has no S3 bucket objects, loader, reset, down, or xtrace logic", () => {
    expect(setup).not.toMatch(/tailscale\s+(?:serve|funnel)\s+reset/);
    expect(setup).not.toContain("--reset");
    expect(setup).not.toMatch(/tailscale\s+down/);
    expect(setup).not.toMatch(/systemctl\s+(?:stop|disable)\s+tailscaled/);
    for (const stale of [
      "aws s3",
      "s3 rm",
      "s3 cp",
      "head-object",
      "set-resource-access-for-bucket",
      "remove_auth_key_object",
      "tailscale-setup-wrapper",
      "TAILSCALE_AUTH_KEY_OBJECT",
      "TAILSCALE_SETUP_SCRIPT_OBJECT",
      "lightsail",
    ]) {
      expect(setup.toLowerCase()).not.toContain(stale.toLowerCase());
    }
    expect(setup).not.toMatch(/\bset\s+-x\b|xtrace/);
  });

  it("installs and upgrades Tailscale through the official package repository", () => {
    expect(setup).toContain("version_at_least");
    expect(setup).toContain("1.52.0");
    expect(setup).toContain("tailscale version | awk 'NR==1 {print $1}'");
    expect(setup).toContain("dpkg --compare-versions");
    expect(setup).toContain("curl -fsSL --retry 3 --retry-delay 2");
    expect(setup).toContain("https://pkgs.tailscale.com/stable/ubuntu/");
    expect(setup).toContain(".noarmor.gpg");
    expect(setup).toContain(".tailscale-keyring.list");
    expect(setup).toContain("install -m 0644 -o root -g root");
    expect(setup).toContain(
      "/usr/share/keyrings/tailscale-archive-keyring.gpg",
    );
    expect(setup).toContain("/etc/apt/sources.list.d/tailscale.list");
    expect(setup).toContain("export DEBIAN_FRONTEND=noninteractive");
    expect(setup).toContain("apt-get -o DPkg::Lock::Timeout=300 update -y");
    expect(setup).toContain(
      "apt-get -o DPkg::Lock::Timeout=300 install -y tailscale",
    );
    expect(setup).toContain("systemctl enable --now tailscaled.service");
    expect(setup).toContain("NeedsLogin");
  });

  it("uses supported Serve and Funnel CLI flags and OpenCodeBazook enrollment options", () => {
    expect(setup).toContain("timeout 90 tailscale serve --bg --yes --https=");
    expect(setup).toContain("timeout 90 tailscale funnel --bg --yes --https=");
    expect(setup).toContain('--auth-key="file:${KEY_FILE}"');
    expect(setup).toContain('--hostname="${SHORT_NAME}"');
    expect(setup).toContain('--advertise-tags="tag:opencode-bazook"');
    expect(setup).toContain('index("tag:opencode-bazook")');
    expect(setup).toContain("--timeout=60s");
    expect(setup).toContain("--force-reauth");
    expect(setup).toContain("CertDomains");
    expect(setup).toContain("cert_domain_covers");
    expect(setup).toContain("MagicDNS");
    expect(setup).toContain("HTTPS Certificates");
    expect(setup).toContain("wait_for 60");
    expect(setup).toContain("wait_for 120");
    expect(setup).toContain("SHORT_NAME");
    expect(setup).toContain("EXPECTED_SUFFIX");
    expect(setup).not.toContain("tag:opencode-lightsail");
  });

  it("fetches auth keys from Parameter Store with decryption and safe temp handling", () => {
    expect(setup).toContain(
      'aws ssm get-parameter --name "$K" --with-decryption --output json --region "$R"',
    );
    expect(setup).toContain("ParameterNotFound");
    expect(setup).toContain("KMS|Decrypt|IncorrectKey|InvalidKey");
    expect(setup).toContain(
      "AccessDenied|Access Denied|Forbidden|403|Unauthorized|NotAuthorized",
    );
    expect(setup).toContain("SecureString");
    expect(setup).toContain("not SecureString");
    expect(setup).toContain("is empty");
    expect(setup).toContain("without Parameter.Value");
    expect(setup).toContain("tr -d '\\r\\n'");
    expect(setup).toContain("mktemp -d /run/opencode-tailscale.XXXXXX");
    expect(setup).toContain("chmod 0700");
    expect(setup).toContain("chmod 0600");
    expect(setup).toContain("umask 077");
    expect(setup).toContain("shred -u");
    expect(setup).toContain("command -v shred");
    expect(setup).toContain("trap cleanup EXIT");
    expect(setup).toMatch(
      /if \[ "\$reauth" = 0 \] && \[ "\$backend_state" = Running \]; then\s+verify_node\s+else\s+fetch_auth_key/,
    );
    expect(setup).not.toMatch(
      /(?:echo|printf|cat)[^\n]*(?:\$k\b|\$KEY_FILE\b)/,
    );
    expect(setup).not.toMatch(/tailscale up[^\n]*tskey/);
    expect(setup).not.toMatch(/tailscale up[^\n]*\(cat/);
    expect(setup).not.toContain("secrets.env");
  });

  it("implements Serve ownership, locking, state persistence, and removal", () => {
    expect(setup).toContain("flock -n 9");
    expect(setup).toContain(
      "another tailscale-setup command is running; wait for it to finish",
    );
    expect(setup).toContain("no owned Tailscale Serve handler recorded");
    expect(setup).toContain(
      '{"version":1,"hostname":"%s","hostport":"%s","port":%s,"access":"%s","target":"%s"}',
    );
    expect(setup).toContain("mktemp");
    expect(setup).toContain("mv -f");
    expect(setup).toContain("chmod 0600");
    expect(setup).toContain("refuse:web-port-collision");
    expect(setup).toContain("refuse:tcp-port-collision");
    expect(setup).toContain("refuse:orphan-tcp");
    expect(setup).toContain("refuse:handler-drift");
    expect(setup).toContain("refuse:inconsistent-tcp");
    expect(setup).toContain("refuse:funnel-public");
    expect(setup).toContain("timeout 90 tailscale serve status --json");
    expect(setup).toContain("timeout 90 tailscale funnel --https=");
    expect(setup).toContain("timeout 90 tailscale serve --https=");
    expect(setup).toContain("off");
    expect(setup).toContain("funnel_enabled");
    expect(setup).toContain("port_has_foreign_web");
    expect(setup).toContain("handler_is_exact");
    expect(setup).toContain("state_matches_desired");
    expect(setup).toContain("classify_remove_state");
    expect(setup).toMatch(
      /if \[\[ "\$\{BASH_SOURCE\[0\]\}" == "\$0" \]\]; then\s+main "\$@"\s+fi/,
    );
    const mainStart = setup.indexOf("main() {");
    const mainEnd = setup.indexOf('\nif [[ "${BASH_SOURCE[0]}"', mainStart);
    expect(mainStart).toBeGreaterThanOrEqual(0);
    expect(mainEnd).toBeGreaterThan(mainStart);
    const mainBody = setup.slice(mainStart, mainEnd);
    expect(mainBody).toContain('[ "$c" = status ]');
    expect(mainBody).toContain('cat "$S" 2>/dev/null || true');
    expect(mainBody.indexOf('[ "$c" = status ]')).toBeLessThan(
      mainBody.indexOf("acquire_lock"),
    );
    expect(setup).toContain("umask 077");
    expect(setup).not.toContain("systemctl stop tailscaled");
  });

  it("prints WARNING and Funnel prerequisites with the visible warning text", () => {
    expect(setup).toContain("Tailscale Funnel is public");
    expect(setup).toContain("anyone with the URL can reach OpenCode");
    expect(setup).toContain(
      "Tailscale advises against Funnel for sensitive data",
    );
    expect(setup).toContain("--yes");
    expect(setup).toContain("admin");
    expect(setup).toContain("approve");
    expect(setup).toContain("tailscaleHttpsPort=8443/10000");
  });
});

describe("tailscale-setup.sh pure functions", () => {
  it("normalizes serve status including empty objects and null fields", () => {
    for (const input of [
      "",
      "   \n\t",
      "{}",
      '{"Web":null,"TCP":null,"AllowFunnel":null}',
    ]) {
      expect(JSON.parse(invoke("normalize_serve_status", [input]))).toEqual({
        Web: {},
        TCP: {},
        AllowFunnel: {},
      });
    }
    for (const [input, expected] of [
      ['{"Web":null}', { Web: {}, TCP: {}, AllowFunnel: {} }],
      ['{"TCP":null}', { Web: {}, TCP: {}, AllowFunnel: {} }],
      ['{"AllowFunnel":null}', { Web: {}, TCP: {}, AllowFunnel: {} }],
      [
        JSON.stringify({ Web: exactWeb() }),
        { Web: exactWeb(), TCP: {}, AllowFunnel: {} },
      ],
    ] as const) {
      expect(JSON.parse(invoke("normalize_serve_status", [input]))).toEqual(
        expected,
      );
    }
    const full = stateJson({
      Web: exactWeb(),
      TCP: tcpOk,
      AllowFunnel: { [HOSTPORT]: true },
    });
    expect(JSON.parse(invoke("normalize_serve_status", [full]))).toEqual(
      JSON.parse(full),
    );
    for (const malformed of [
      "{bad",
      "[]",
      "null",
      '{"Web":[]}',
      '{"TCP":"x"}',
      '{"AllowFunnel":true}',
    ]) {
      expectFailure("normalize_serve_status " + shellQuote(malformed));
    }
  });

  it("detects exact handlers with trailing-slash tolerance and strict keys", () => {
    const exact = stateJson({ Web: exactWeb(), TCP: tcpOk });
    expect(invokeStatus("handler_is_exact", [exact, HOSTPORT, TARGET])).toBe(0);
    expect(
      invokeStatus("handler_is_exact", [
        stateJson({ Web: exactWeb(TARGET + "/") }),
        HOSTPORT,
        TARGET + "/",
      ]),
    ).toBe(0);
    expect(
      invokeStatus("handler_is_exact", [
        stateJson({ Web: exactWeb("http://127.0.0.1:9999") }),
        HOSTPORT,
        TARGET,
      ]),
    ).not.toBe(0);
    expect(
      invokeStatus("handler_is_exact", [
        stateJson({
          Web: exactWeb(TARGET, {
            "/": { Proxy: TARGET },
            "/extra": { Proxy: TARGET },
          }),
        }),
        HOSTPORT,
        TARGET,
      ]),
    ).not.toBe(0);
    expect(
      invokeStatus("handler_is_exact", [
        stateJson({ Web: exactWeb() }),
        "other.tail1234.ts.net:443",
        TARGET,
      ]),
    ).not.toBe(0);
    expectFailure("handler_is_exact " + shellQuote(stateJson({ Web: {} })));
  });

  it("detects foreign web listeners and Funnel visibility", () => {
    expect(
      invokeStatus("port_has_foreign_web", [
        stateJson({ Web: { "other:443": {} } }),
        HOSTPORT,
        PORT,
      ]),
    ).toBe(0);
    expect(
      invokeStatus("port_has_foreign_web", [
        stateJson({ Web: { [HOSTPORT]: {} } }),
        HOSTPORT,
        PORT,
      ]),
    ).not.toBe(0);
    expect(
      invokeStatus("port_has_foreign_web", [
        stateJson({ Web: { "other:8443": {} } }),
        HOSTPORT,
        PORT,
      ]),
    ).not.toBe(0);
    expect(
      invokeStatus("funnel_enabled", [
        stateJson({ AllowFunnel: { [HOSTPORT]: true } }),
        HOSTPORT,
      ]),
    ).toBe(0);
    expect(
      invokeStatus("funnel_enabled", [
        stateJson({ AllowFunnel: {} }),
        HOSTPORT,
      ]),
    ).not.toBe(0);
    for (const value of [false, null]) {
      expect(
        invokeStatus("funnel_enabled", [
          stateJson({ AllowFunnel: { [HOSTPORT]: value } }),
          HOSTPORT,
        ]),
      ).not.toBe(0);
    }
  });

  it("classifies every live Serve state-machine row in priority order", () => {
    const exact = exactWeb();
    expect(classifyLive(stateJson())).toBe("create:serve");
    expect(classifyLive(stateJson(), "funnel")).toBe("create:funnel");
    expect(classifyLive(stateJson({ Web: { "other:443": {} } }))).toBe(
      "refuse:web-port-collision",
    );
    expect(classifyLive(stateJson({ TCP: { [PORT]: { HTTPS: false } } }))).toBe(
      "refuse:tcp-port-collision",
    );
    expect(classifyLive(stateJson({ TCP: tcpOk }))).toBe("refuse:orphan-tcp");
    expect(
      classifyLive(
        stateJson({
          Web: { [HOSTPORT]: { Handlers: { "/": { Proxy: "http://bad" } } } },
          TCP: tcpOk,
        }),
      ),
    ).toBe("refuse:handler-drift");
    expect(
      classifyLive(
        stateJson({
          Web: exactWeb(TARGET, {
            "/": { Proxy: TARGET },
            "/extra": { Proxy: TARGET },
          }),
          TCP: tcpOk,
        }),
      ),
    ).toBe("refuse:handler-drift");
    expect(classifyLive(stateJson({ Web: exact }))).toBe(
      "refuse:inconsistent-tcp",
    );
    expect(
      classifyLive(
        stateJson({
          Web: exact,
          TCP: tcpOk,
          AllowFunnel: { [HOSTPORT]: true },
        }),
        "serve",
      ),
    ).toBe("refuse:funnel-public");
    expect(
      classifyLive(
        stateJson({
          Web: exact,
          TCP: tcpOk,
          AllowFunnel: { [HOSTPORT]: true },
        }),
        "funnel",
      ),
    ).toBe("adopt:funnel");
    expect(classifyLive(stateJson({ Web: exact, TCP: tcpOk }))).toBe(
      "adopt:serve",
    );
    expect(classifyLive(stateJson({ Web: exact, TCP: tcpOk }), "funnel")).toBe(
      "enable:funnel",
    );
    for (const access of ["serve", "funnel"] as const) {
      expect(
        classifyLive(
          stateJson({
            Web: exact,
            TCP: tcpOk,
            AllowFunnel: { [HOSTPORT]: "true" },
          }),
          access,
        ),
      ).toBe(access === "serve" ? "adopt:serve" : "enable:funnel");
    }
    expect(
      classifyLive(
        stateJson({
          Web: { "other:8443": {} },
          TCP: { "8443": { HTTPS: true } },
          AllowFunnel: { "other:8443": true },
        }),
      ),
    ).toBe("create:serve");
    expect(
      invoke("classify_live_state", [
        stateJson(),
        HOSTPORT,
        PORT,
        TARGET,
        "bad",
      ]),
    ).toBe("refuse:invalid-access");
    expect(classifyLive("[]")).toBe("refuse:malformed");
    expect(classifyLive("{bad")).toBe("refuse:malformed");
  });

  it("validates state files against desired and remove-specific fields", () => {
    const valid = stateFileFixture();
    const args = [HOST, HOSTPORT, PORT, "serve", TARGET];
    expect(invokeStatus("state_matches_desired", [valid, ...args])).toBe(0);
    expect(invokeStatus("state_matches_desired", [valid])).toBe(0);
    for (const mismatch of [
      { version: 2 },
      { hostname: "other.tail1234.ts.net" },
      { hostport: "box.tail1234.ts.net:8443" },
      { port: "443" },
      { access: "funnel" },
      { target: "http://127.0.0.1:1" },
    ]) {
      expect(
        invokeStatus("state_matches_desired", [
          stateFileFixture(mismatch),
          ...args,
        ]),
      ).not.toBe(0);
    }
    for (const malformed of ["", "{bad", "[]", "null"]) {
      expectFailure("state_matches_desired " + shellQuote(malformed));
    }
  });

  it("classifies removal states and preserves refusal semantics", () => {
    const serve = stateJson({ Web: exactWeb(), TCP: tcpOk });
    const funnel = stateJson({
      Web: exactWeb(),
      TCP: tcpOk,
      AllowFunnel: { [HOSTPORT]: true },
    });
    expect(classifyRemove(serve, "serve")).toBe("remove:serve");
    expect(classifyRemove(funnel, "funnel")).toBe("remove:funnel");
    expect(
      classifyRemove(
        stateJson({
          Web: exactWeb("http://127.0.0.1:9999"),
          TCP: tcpOk,
        }),
        "serve",
      ),
    ).toBe("refuse:handler-drift");
    expect(classifyRemove(funnel, "serve")).toBe("refuse:visibility-mismatch");
    expect(classifyRemove(serve, "funnel")).toBe("refuse:visibility-mismatch");
    expect(
      classifyRemove(
        stateJson({
          Web: { ...exactWeb(), "other:443": { Handlers: exactHandler() } },
          TCP: tcpOk,
        }),
        "serve",
      ),
    ).toBe("refuse:web-port-collision");
    expect(classifyRemove(stateJson({ Web: exactWeb() }), "serve")).toBe(
      "refuse:inconsistent-tcp",
    );
    expect(classifyRemove(stateJson({ TCP: tcpOk }), "serve")).toBe(
      "refuse:handler-drift",
    );
    expect(classifyRemove("{bad", "serve")).toBe("refuse:malformed");
    expect(
      invoke("classify_remove_state", [serve, HOSTPORT, PORT, TARGET, "bad"]),
    ).toBe("refuse:malformed");
  });

  it("matches certificate domains by exact, wildcard, and label-boundary suffix", () => {
    expect(invokeStatus("cert_domain_covers", [HOST, HOST])).toBe(0);
    expect(
      invokeStatus("cert_domain_covers", [HOST, "*.tail1234.ts.net"]),
    ).toBe(0);
    expect(
      invokeStatus("cert_domain_covers", [
        "a.b.tail1234.ts.net",
        "*.tail1234.ts.net",
      ]),
    ).not.toBe(0);
    expect(invokeStatus("cert_domain_covers", [HOST, "tail1234.ts.net"])).toBe(
      0,
    );
    expect(
      invokeStatus("cert_domain_covers", [
        ".tail1234.ts.net",
        "*.tail1234.ts.net",
      ]),
    ).not.toBe(0);
    expect(
      invokeStatus("cert_domain_covers", [
        "tail1234.ts.net",
        "*.tail1234.ts.net",
      ]),
    ).not.toBe(0);
    expect(invokeStatus("cert_domain_covers", [HOST, "*"])).not.toBe(0);
    expect(
      invokeStatus("cert_domain_covers", ["notbox.tail1234.ts.net", HOST]),
    ).not.toBe(0);
    expect(
      invokeStatus("cert_domain_covers", [
        "evilbox.tail1234.ts.net",
        "box.tail1234.ts.net",
      ]),
    ).not.toBe(0);
    expect(
      invokeStatus("cert_domain_covers", [
        "box.tail1234.ts.net",
        "box.tail1234.ts.net.evil",
      ]),
    ).not.toBe(0);
  });

  it("verifies node identity, tags, and MagicDNS before Serve or Funnel", () => {
    const status = (overrides: Record<string, unknown> = {}): string =>
      JSON.stringify({
        BackendState: "Running",
        Self: {
          DNSName: HOST + ".",
          Tags: ["tag:opencode-bazook"],
        },
        CurrentTailnet: {
          MagicDNSSuffix: "tail1234.ts.net.",
          MagicDNSEnabled: true,
        },
        CertDomains: [HOST],
        ...overrides,
      });
    const verify = (json: string): number =>
      statusOf(
        "tailscale(){ printf '%s' " + shellQuote(json) + "; }\nverify_node",
      );
    expect(verify(status())).toBe(0);
    expect(
      verify(
        status({ Self: { DNSName: HOST, Tags: ["tag:opencode-bazook"] } }),
      ),
    ).toBe(0);
    expect(
      verify(
        status({
          CurrentTailnet: { MagicDNSSuffix: "tail1234.ts.net." },
        }),
      ),
    ).toBe(0);
    for (const overrides of [
      { BackendState: "NeedsLogin" },
      {
        Self: {
          DNSName: "other.tail1234.ts.net.",
          Tags: ["tag:opencode-bazook"],
        },
      },
      { Self: { DNSName: HOST + "." } },
      { Self: { DNSName: HOST + ".", Tags: ["tag:wrong"] } },
      { Self: { DNSName: HOST + ".", Tags: "tag:opencode-bazook" } },
      {
        CurrentTailnet: {
          MagicDNSSuffix: "other.ts.net.",
          MagicDNSEnabled: true,
        },
      },
      {
        CurrentTailnet: {
          MagicDNSSuffix: "tail1234.ts.net.",
          MagicDNSEnabled: false,
        },
      },
    ]) {
      expect(verify(status(overrides))).not.toBe(0);
    }
  });

  it("requires a covering CertDomains entry before Serve or Funnel", () => {
    const check = (domains: string[]): number =>
      statusOf(
        "tailscale(){ printf '%s' " +
          shellQuote(JSON.stringify({ CertDomains: domains })) +
          "; }\ncheck_cert_domains",
      );
    expect(check([HOST])).toBe(0);
    expect(check(["*.tail1234.ts.net"])).toBe(0);
    expect(check(["tail1234.ts.net"])).toBe(0);
    expect(check([])).not.toBe(0);
    expect(check(["other.tail1234.ts.net"])).not.toBe(0);
    expect(check(["evilbox.tail1234.ts.net"])).not.toBe(0);
    expect(check([".tail1234.ts.net"])).not.toBe(0);
  });

  it("compares Tailscale versions with a dpkg or portable semantic fallback", () => {
    for (const [version, expected] of [
      ["1.51.9", false],
      ["1.52.0", true],
      ["1.84.1", true],
      ["1.52.0-rc1", true],
    ] as const) {
      expect(invokeStatus("version_at_least", [version, "1.52.0"])).toBe(
        expected ? 0 : 1,
      );
    }
    for (const malformed of ["1.52", "1.52.0.1", "banana", ""]) {
      expect(invokeStatus("version_at_least", [malformed, "1.52.0"])).toBe(2);
    }
  });
});

describe("tailscale-setup.sh auth key fetch from Parameter Store", () => {
  const FAKE_AWS = `#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >> "\${FAKE_AWS_LOG}"
case "$*" in
  "ssm get-parameter "*)
    ;;
  *)
    echo "unexpected aws invocation: $*" >&2
    exit 99
    ;;
esac
if [ -f "\${FAKE_AWS_STDOUT_FILE:-/nonexistent}" ]; then
  cat "\${FAKE_AWS_STDOUT_FILE}"
fi
if [ -f "\${FAKE_AWS_STDERR_FILE:-/nonexistent}" ]; then
  cat "\${FAKE_AWS_STDERR_FILE}" >&2
fi
exit "\${FAKE_AWS_STATUS:-0}"
`;

  const tempRoots: string[] = [];
  afterAll(() => {
    for (const root of tempRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  interface AuthHarness {
    root: string;
    tempRoot: string;
    log: string;
    stdoutFile: string;
    stderrFile: string;
    run: (
      env?: Record<string, string>,
      command?: string,
    ) => { status: number | null; stdout: string; stderr: string };
  }

  const createAuthHarness = (): AuthHarness => {
    mkdirSync("/tmp/opencode", { recursive: true });
    const root = mkdtempSync(
      join("/tmp/opencode", "opencode-bazook-tailscale-auth-"),
    );
    tempRoots.push(root);
    const tempRoot = join(root, "tmp");
    const binDir = join(root, "bin");
    mkdirSync(tempRoot);
    mkdirSync(binDir);
    const log = join(root, "aws.log");
    const stdoutFile = join(root, "aws.stdout");
    const stderrFile = join(root, "aws.stderr");
    const scriptPath = join(root, "tailscale-setup.sh");
    writeFileSync(
      scriptPath,
      setup.replaceAll(
        "/run/opencode-tailscale.XXXXXX",
        join(tempRoot, "ts.XXXXXX"),
      ),
    );
    const awsPath = join(binDir, "aws");
    writeFileSync(awsPath, FAKE_AWS, { mode: 0o755 });
    return {
      root,
      tempRoot,
      log,
      stdoutFile,
      stderrFile,
      run: (env = {}, command) => {
        const result = spawnSync(
          "bash",
          [
            "-c",
            [
              "set -euo pipefail",
              "trap cleanup EXIT",
              "source " + JSON.stringify(scriptPath),
              command ?? "fetch_auth_key",
            ].join("\n"),
          ],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: `${binDir}:${process.env.PATH ?? ""}`,
              FAKE_AWS_LOG: log,
              FAKE_AWS_STDOUT_FILE: stdoutFile,
              FAKE_AWS_STDERR_FILE: stderrFile,
              ...env,
            },
          },
        );
        if (result.error) throw result.error;
        return {
          status: result.status,
          stdout: result.stdout,
          stderr: result.stderr,
        };
      },
    };
  };

  const writeAwsOutput = (harness: AuthHarness, value: unknown): void => {
    writeFileSync(
      harness.stdoutFile,
      JSON.stringify({ Parameter: { Type: "SecureString", Value: value } }),
    );
  };

  it("reads the SecureString with decryption, strips CR/LF, and shreds temp files on exit", () => {
    const harness = createAuthHarness();
    writeAwsOutput(harness, "tskey-auth-SENTINEL\r\n");
    const result = harness.run(
      {},
      [
        "fetch_auth_key",
        'key="$KEY_FILE"',
        'printf "MODE=%s\n" "$(stat -c %a "$key")"',
        'printf "DIRMODE=%s\n" "$(stat -c %a "$(dirname "$key")")"',
        'printf "VALUE=%s\n" "$(cat "$key")"',
      ].join("\n"),
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("MODE=600");
    expect(result.stdout).toContain("DIRMODE=700");
    expect(result.stdout).toContain("VALUE=tskey-auth-SENTINEL\n");
    expect(result.stdout).not.toContain("SENTINEL\r");
    expect(readFileSync(harness.log, "utf8")).toContain(
      "ssm get-parameter --name /opencode-bazook/opencode-bazook/tailscale-auth-key --with-decryption --output json --region eu-west-2",
    );
    expect(readdirSync(harness.tempRoot)).toEqual([]);
  });

  it("never prints the fetched key value", () => {
    const harness = createAuthHarness();
    writeAwsOutput(harness, "tskey-auth-TOPSECRET\n");
    const result = harness.run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain("TOPSECRET");
    expect(result.stderr).not.toContain("TOPSECRET");
    expect(readdirSync(harness.tempRoot)).toEqual([]);
  });

  const failureCases: Array<{
    name: string;
    setup: (harness: AuthHarness) => void;
    expected: string[];
    awsStatus?: string;
  }> = [
    {
      name: "ParameterNotFound",
      setup: (harness) => {
        writeFileSync(
          harness.stderrFile,
          "An error occurred (ParameterNotFound) when calling the GetParameter operation: Parameter not found.\n",
        );
      },
      expected: [
        "missing SSM Parameter Store auth key",
        "/opencode-bazook/opencode-bazook/tailscale-auth-key",
        "SecureString",
        "apply",
      ],
      awsStatus: "254",
    },
    {
      name: "AccessDenied",
      setup: (harness) => {
        writeFileSync(
          harness.stderrFile,
          "An error occurred (AccessDeniedException) when calling the GetParameter operation: Access Denied\n",
        );
      },
      expected: [
        "access denied reading SSM parameter",
        "/opencode-bazook/opencode-bazook/tailscale-auth-key",
        "ssm:GetParameter",
      ],
      awsStatus: "254",
    },
    {
      name: "Unauthorized",
      setup: (harness) => {
        writeFileSync(
          harness.stderrFile,
          "An error occurred (UnauthorizedOperation) when calling the GetParameter operation: Unauthorized\n",
        );
      },
      expected: [
        "access denied reading SSM parameter",
        "/opencode-bazook/opencode-bazook/tailscale-auth-key",
        "ssm:GetParameter",
      ],
      awsStatus: "254",
    },
    {
      name: "KMS decrypt failure",
      setup: (harness) => {
        writeFileSync(
          harness.stderrFile,
          "An error occurred (KMSInvalidStateException) when calling the GetParameter operation: decrypt failed\n",
        );
      },
      expected: [
        "cannot decrypt SSM parameter",
        "/opencode-bazook/opencode-bazook/tailscale-auth-key",
        "aws/ssm",
      ],
      awsStatus: "254",
    },
    {
      name: "non-SecureString parameter",
      setup: (harness) => {
        writeFileSync(
          harness.stdoutFile,
          JSON.stringify({
            Parameter: { Type: "String", Value: "tskey-auth-TOPSECRET" },
          }),
        );
      },
      expected: [
        "is type String, not SecureString",
        "/opencode-bazook/opencode-bazook/tailscale-auth-key",
      ],
    },
    {
      name: "missing Parameter.Value",
      setup: (harness) => {
        writeFileSync(
          harness.stdoutFile,
          JSON.stringify({ Parameter: { Type: "SecureString" } }),
        );
      },
      expected: [
        "without Parameter.Value",
        "/opencode-bazook/opencode-bazook/tailscale-auth-key",
      ],
    },
    {
      name: "empty value",
      setup: (harness) => {
        writeAwsOutput(harness, "");
      },
      expected: [
        "is empty",
        "/opencode-bazook/opencode-bazook/tailscale-auth-key",
      ],
    },
    {
      name: "CR/LF-only value",
      setup: (harness) => {
        writeAwsOutput(harness, "\r\n");
      },
      expected: [
        "is empty",
        "/opencode-bazook/opencode-bazook/tailscale-auth-key",
      ],
    },
    {
      name: "unexpected AWS failure",
      setup: (harness) => {
        writeFileSync(
          harness.stderrFile,
          "An error occurred (InternalServerError): boom\n",
        );
      },
      expected: [
        "cannot read SSM auth key parameter",
        "ssm:GetParameter",
        "InternalServerError",
      ],
      awsStatus: "254",
    },
  ];

  for (const testCase of failureCases) {
    it(`reports an actionable error for ${testCase.name} and cleans temp files`, () => {
      const harness = createAuthHarness();
      testCase.setup(harness);
      const result = harness.run(
        testCase.awsStatus ? { FAKE_AWS_STATUS: testCase.awsStatus } : {},
      );
      expect(result.status).toBe(1);
      for (const expected of testCase.expected) {
        expect(result.stderr).toContain(expected);
      }
      expect(result.stdout).not.toContain("TOPSECRET");
      expect(result.stderr).not.toContain("TOPSECRET");
      expect(readdirSync(harness.tempRoot)).toEqual([]);
    });
  }

  it("fails actionable if the JSON response is invalid", () => {
    const harness = createAuthHarness();
    writeFileSync(harness.stdoutFile, "not-json\n");
    const result = harness.run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("without Parameter.Value");
    expect(readdirSync(harness.tempRoot)).toEqual([]);
  });
});

describe("tailscale-setup.sh apply enrollment and cleanup behavior", () => {
  const verifiedStatus = JSON.stringify({
    BackendState: "Running",
    Self: {
      DNSName: HOST + ".",
      Tags: ["tag:opencode-bazook"],
    },
    CurrentTailnet: {
      MagicDNSSuffix: "tail1234.ts.net.",
      MagicDNSEnabled: true,
    },
  });

  let applyLogIndex = 0;
  const apply = (
    options: {
      args?: string[];
      waitState?: "Running" | "NeedsLogin";
      status?: string;
      fetchFail?: boolean;
      upFail?: boolean;
      verifyFail?: boolean;
      certFail?: boolean;
      serveFail?: boolean;
    } = {},
  ) => {
    const logPath = join(tempDir, `apply-${applyLogIndex}.log`);
    applyLogIndex += 1;
    const command = [
      "set -euo pipefail",
      "S=/nonexistent/opencode-tailscale-serve.state",
      "ensure_tailscale(){ :; }",
      "systemctl(){ :; }",
      `wait_for(){ O='{"BackendState":"${options.waitState ?? "NeedsLogin"}"}'; return 0; }`,
      `log_call(){ { printf '%s' "$1"; shift; for arg in "$@"; do printf ' %s' "$arg"; done; printf '\\n'; } >> ${shellQuote(logPath)}; }`,
      `fetch_auth_key(){ log_call fetch_auth_key; ${options.fetchFail ? "fail fetch" : ":"}; }`,
      `run_up(){ log_call run_up "$*"; ${options.upFail ? "fail up" : ":"}; }`,
      `verify_node(){ log_call verify_node; ${options.verifyFail ? "fail verify" : ":"}; }`,
      `check_cert_domains(){ log_call check_cert_domains; ${options.certFail ? "fail cert" : ":"}; }`,
      `apply_serve(){ log_call apply_serve; ${options.serveFail ? "fail serve" : ":"}; }`,
      `aws(){ log_call "aws $*"; }`,
      `tailscale(){ printf '%s' ${shellQuote(options.status ?? verifiedStatus)}; }`,
      `run_apply ${(options.args ?? []).join(" ")}`,
    ].join("\n");
    const result = run(command);
    const log = readFileSync(logPath, "utf8");
    return {
      status: result.status ?? 1,
      stdout: result.stdout,
      stderr: result.stderr,
      log,
    };
  };

  it("fetches the auth key and enrolls only when not Running or --reauth is given", () => {
    const enrolled = apply();
    expect(enrolled.status, enrolled.stderr).toBe(0);
    expect(enrolled.log).toContain("fetch_auth_key");
    expect(enrolled.log).toContain("run_up");
    expect(enrolled.log).toContain("verify_node");
    expect(enrolled.log).not.toContain("aws");
    expect(enrolled.log).not.toMatch(/s3|ssm/);

    const reauth = apply({ args: ["--reauth"], waitState: "Running" });
    expect(reauth.status, reauth.stderr).toBe(0);
    expect(reauth.log).toContain("fetch_auth_key");
    expect(reauth.log).toContain("run_up --force-reauth");

    const alreadyRunning = apply({ waitState: "Running" });
    expect(alreadyRunning.status, alreadyRunning.stderr).toBe(0);
    expect(alreadyRunning.log).not.toContain("fetch_auth_key");
    expect(alreadyRunning.log).not.toContain("run_up");
    expect(alreadyRunning.log).toContain("verify_node");
    expect(alreadyRunning.log).toContain("check_cert_domains");
    expect(alreadyRunning.log).toContain("apply_serve");
  });

  it("does not call AWS or remove any object after successful enrollment", () => {
    const result = apply();
    expect(result.status).toBe(0);
    expect(result.log).not.toContain("aws ");
    expect(result.log).not.toMatch(/s3 rm|delete-parameter|remove_auth_key/);
  });

  it("leaves state untouched and exits non-zero when fetch, up, verification, cert, or serve fails", () => {
    const failedCases = [
      { fetchFail: true },
      { upFail: true },
      { verifyFail: true },
      { certFail: true },
      { serveFail: true },
    ];
    for (const options of failedCases) {
      const result = apply(options);
      expect(result.status, JSON.stringify(options)).not.toBe(0);
      expect(result.log, JSON.stringify(options)).not.toMatch(
        /s3 rm|delete-parameter/,
      );
    }
  });
});

describe("tailscale-setup.sh CLI behavior", () => {
  const makeCliScript = (statePath: string): string => {
    const cliPath = join(tempDir, "tailscale-setup-cli.sh");
    writeFileSync(
      cliPath,
      setup.replaceAll("/opt/opencode/tailscale-serve.state", statePath),
    );
    return cliPath;
  };

  it("prints usage for --help and rejects unknown commands", () => {
    const cliPath = makeCliScript(join(tempDir, "missing.state"));
    const help = spawnSync("bash", [cliPath, "--help"], { encoding: "utf8" });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("apply [--reauth]|remove|status");

    const unknown = spawnSync("bash", [cliPath, "bogus"], {
      encoding: "utf8",
    });
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toContain("apply [--reauth]|remove|status");
  });

  it("status is read-only, works without root, and prints the ownership state", () => {
    const statePath = join(tempDir, "cli-status.state");
    const state = stateFileFixture() + "\n";
    writeFileSync(statePath, state);
    const cliPath = makeCliScript(statePath);
    const missing = spawnSync("bash", [cliPath, "status"], {
      encoding: "utf8",
    });
    expect(missing.status).toBe(0);
    expect(missing.stdout).toBe(state);

    const extra = spawnSync("bash", [cliPath, "status", "extra"], {
      encoding: "utf8",
    });
    expect(extra.status).toBe(1);
    expect(extra.stderr).toContain("args");
  });
});
