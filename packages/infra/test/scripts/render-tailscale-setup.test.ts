import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderTailscaleSetupScript } from "../../lib/user-data/render.ts";
import {
  TAILSCALE_FIXTURE,
  TEST_DEPLOYMENT_ID,
  TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
} from "../helpers.ts";

const scriptPath = fileURLToPath(
  new URL("../../scripts/render-tailscale-setup.ts", import.meta.url),
);

const run = (args: string[]) => {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      CDK_DEFAULT_ACCOUNT: "123456789012",
      CDK_DEFAULT_REGION: "eu-west-2",
    },
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
};

describe("render-tailscale-setup command", () => {
  it("renders the setup script offline with the deployed context and new tokens", () => {
    const result = run([
      "-c",
      `deploymentId=${TEST_DEPLOYMENT_ID}`,
      "-c",
      "exposure=tailscale",
      "-c",
      "tailscaleHostname=box.tail1234.ts.net",
      "--context",
      "tailscaleHttpsPort=8443",
      "--context=tailscaleAccess=funnel",
      "-c=tailscaleAuthKeyParameterName=/team/box/auth-key",
    ]);
    expect(result.status, result.stderr).toBe(0);
    const expected = renderTailscaleSetupScript({
      ...TAILSCALE_FIXTURE,
      tailscale: {
        ...TAILSCALE_FIXTURE.tailscale!,
        access: "funnel",
        httpsPort: 8443,
        authKeyParameterName: "/team/box/auth-key",
      },
    });
    expect(result.stdout).toBe(expected);
    expect(result.stdout).toContain('K="/team/box/auth-key"');
    expect(result.stdout).toContain('P="8443"');
    expect(result.stdout).toContain('A="funnel"');
    expect(result.stdout).toContain('--advertise-tags="tag:opencode-bazook"');
    expect(result.stdout).not.toContain("__BUCKET__");
    expect(result.stdout).not.toMatch(/aws s3|head-object|loader/i);
    expect(result.stdout).not.toMatch(/__[A-Z_]+__/g);
  });

  it("defaults the auth-key parameter to the deployment path and uses serve on 443", () => {
    const result = run([
      "--context",
      `deploymentId=${TEST_DEPLOYMENT_ID}`,
      "--context",
      "exposure=tailscale",
      "--context",
      "tailscaleHostname=box.tail1234.ts.net",
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      `K="${TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME}"`,
    );
    expect(result.stdout).toContain('A="serve"');
    expect(result.stdout).toContain('P="443"');
  });

  it("prints help and rejects missing Tailscale context", () => {
    const help = run(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain(
      "Usage: pnpm --filter @opencode-bazook/infra run render:tailscale-setup",
    );

    const missing = run([
      "-c",
      `deploymentId=${TEST_DEPLOYMENT_ID}`,
      "-c",
      "exposure=tailscale",
    ]);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("tailscaleHostname");

    const missingDeploymentId = run([
      "-c",
      "exposure=tailscale",
      "-c",
      "tailscaleHostname=box.tail1234.ts.net",
    ]);
    expect(missingDeploymentId.status).toBe(1);
    expect(missingDeploymentId.stderr).toContain("deploymentId");

    const caddy = run([
      "-c",
      `deploymentId=${TEST_DEPLOYMENT_ID}`,
      "-c",
      "exposure=caddy",
    ]);
    expect(caddy.status).toBe(1);
    expect(caddy.stderr).toContain("requires exposure=tailscale");
  });
});
