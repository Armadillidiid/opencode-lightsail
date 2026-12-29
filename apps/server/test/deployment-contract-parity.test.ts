import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import { DeploymentRequest } from "@opencode-bazook/contracts";
import { configSchema, loadConfig } from "@opencode-bazook/infra";
import {
  TEST_DEPLOYMENT_ID,
  TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
} from "./helpers/deployment.ts";

const environment = { CDK_DEFAULT_ACCOUNT: "123456789012" };

const decodeRequest = (input: unknown): DeploymentRequest =>
  Schema.decodeUnknownSync(DeploymentRequest, {
    onExcessProperty: "error",
  })(input);

const contractAccepts = (input: unknown): boolean => {
  try {
    decodeRequest(input);
    return true;
  } catch {
    return false;
  }
};

const infraAcceptsConfig = (context: Record<string, unknown>): boolean =>
  configSchema.safeParse({
    ...context,
    environment,
  }).success;

/**
 * Shared DeploymentRequest fields must agree between contract and infra.
 * deploymentId is infra-only (injected by server/CLI), never part of
 * DeploymentRequest, so shared-field checks supply it explicitly to infra.
 */
const infraAcceptsSharedRequestField = (
  context: Record<string, unknown>,
): boolean =>
  infraAcceptsConfig({
    ...context,
    deploymentId: TEST_DEPLOYMENT_ID,
  });

const loadRawContext = (context: Record<string, unknown>) =>
  loadConfig((key) => context[key], environment);

const loadDecodedWithInjectedDeploymentId = (decoded: DeploymentRequest) =>
  loadConfig(
    (key) =>
      key === "deploymentId" ? TEST_DEPLOYMENT_ID : Reflect.get(decoded, key),
    environment,
  );

const loadContextWithInjectedDeploymentId = (
  context: Record<string, unknown>,
) =>
  loadConfig(
    (key) => (key === "deploymentId" ? TEST_DEPLOYMENT_ID : context[key]),
    environment,
  );

const fieldCases: ReadonlyArray<{
  readonly field: string;
  readonly value: unknown;
  readonly accepted: boolean;
}> = [
  { field: "hostname", value: "oc.example.com", accepted: true },
  { field: "hostname", value: "https://oc.example.com", accepted: false },
  { field: "instanceName", value: "bazook", accepted: true },
  { field: "instanceName", value: "Bad_Name", accepted: false },
  { field: "instanceType", value: "t3.large", accepted: true },
  { field: "instanceType", value: "t3", accepted: false },
  { field: "opencodeVersion", value: "2.7.0", accepted: true },
  { field: "opencodeVersion", value: "v2.7.0", accepted: false },
  { field: "dnsMode", value: "manual", accepted: true },
  { field: "dnsMode", value: "public", accepted: false },
  { field: "hostedZoneId", value: "Z1234567890ABC", accepted: true },
  { field: "hostedZoneId", value: "Z-123", accepted: false },
  { field: "tlsMode", value: "http", accepted: true },
  { field: "tlsMode", value: "https", accepted: false },
  { field: "recordName", value: "bazook.example.com", accepted: true },
  { field: "recordName", value: "https://bazook.example.com", accepted: false },
  { field: "bucketName", value: "my-bazook-bucket", accepted: true },
  { field: "bucketName", value: "INVALID", accepted: false },
  { field: "backupRetentionDays", value: 30, accepted: true },
  { field: "backupRetentionDays", value: "30", accepted: true },
  { field: "backupRetentionDays", value: 0, accepted: false },
  { field: "backupRetentionDays", value: 3651, accepted: false },
  { field: "backupRetentionDays", value: "0", accepted: false },
  { field: "backupRetentionDays", value: "3651", accepted: false },
  { field: "backupRetentionDays", value: "1.5", accepted: false },
  { field: "backupRetentionDays", value: "abc", accepted: false },
  { field: "backupRetentionDays", value: 1.5, accepted: false },
  { field: "exposure", value: "caddy", accepted: true },
  { field: "exposure", value: "public", accepted: false },
  { field: "tailscaleHostname", value: "box.tail1234.ts.net", accepted: true },
  { field: "tailscaleHostname", value: "box.example.com", accepted: false },
  { field: "tailscaleAccess", value: "serve", accepted: true },
  { field: "tailscaleAccess", value: "public", accepted: false },
  { field: "tailscaleHttpsPort", value: 443, accepted: true },
  { field: "tailscaleHttpsPort", value: "8443", accepted: true },
  { field: "tailscaleHttpsPort", value: 80, accepted: false },
  { field: "tailscaleHttpsPort", value: "80", accepted: false },
  { field: "tailscaleHttpsPort", value: "443.0", accepted: false },
  {
    field: "tailscaleAuthKeyParameterName",
    value: TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
    accepted: true,
  },
  {
    field: "tailscaleAuthKeyParameterName",
    value: "/opencode-bazook/../tailscale-auth-key",
    accepted: false,
  },
  { field: "subnetId", value: "subnet-0123456789abcdef0", accepted: true },
  { field: "subnetId", value: "subnet-xyz", accepted: false },
];

describe("DeploymentRequest / infra config parity", () => {
  it.each(fieldCases)(
    "$field = $value agrees between contract and infra ($accepted)",
    ({ field, value, accepted }) => {
      const input = { [field]: value };
      expect(contractAccepts(input)).toBe(accepted);
      expect(infraAcceptsSharedRequestField(input)).toBe(accepted);
    },
  );

  it("requires deploymentId in infra config while a DeploymentRequest omits it", () => {
    expect(contractAccepts({})).toBe(true);
    expect(infraAcceptsConfig({})).toBe(false);
    expect(infraAcceptsConfig({ deploymentId: TEST_DEPLOYMENT_ID })).toBe(true);
    expect(() => loadRawContext({})).toThrow(/Context "deploymentId"/);
  });

  it("rejects deploymentId as a DeploymentRequest field while infra config requires it", () => {
    expect(contractAccepts({ deploymentId: TEST_DEPLOYMENT_ID })).toBe(false);
    expect(() => decodeRequest({ deploymentId: TEST_DEPLOYMENT_ID })).toThrow();
    expect(infraAcceptsConfig({ deploymentId: TEST_DEPLOYMENT_ID })).toBe(true);
    expect(() => loadRawContext({ deploymentId: "NOT-A-UUID" })).toThrow(
      /Context "deploymentId"/,
    );
  });

  it("coerces digit-string backupRetentionDays identically", () => {
    const decoded = decodeRequest({ backupRetentionDays: "30" });
    expect(decoded.backupRetentionDays).toBe(30);
    expect(
      loadDecodedWithInjectedDeploymentId(decoded).backupRetentionDays,
    ).toBe(30);
  });

  it("coerces digit-string tailscaleHttpsPort identically", () => {
    const decoded = decodeRequest({
      exposure: "tailscale",
      tailscaleHostname: "box.tail1234.ts.net",
      tailscaleHttpsPort: "8443",
    });
    expect(decoded.tailscaleHttpsPort).toBe(8443);
    expect(
      loadDecodedWithInjectedDeploymentId(decoded).tailscale?.httpsPort,
    ).toBe(8443);
  });

  const crossFieldFailures: ReadonlyArray<{
    readonly label: string;
    readonly context: Readonly<Record<string, unknown>>;
    readonly message: string;
  }> = [
    {
      label: "route53 without hostedZoneId",
      context: { dnsMode: "route53" },
      message: "hostedZoneId",
    },
    {
      label: "tailscale without tailscaleHostname",
      context: { exposure: "tailscale" },
      message: "tailscaleHostname",
    },
    {
      label: "tailscale with tlsMode http",
      context: {
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        tlsMode: "http",
      },
      message: "tlsMode",
    },
    {
      label: "caddy with funnel access",
      context: { exposure: "caddy", tailscaleAccess: "funnel" },
      message: "tailscaleAccess",
    },
    {
      label: "tailscale with route53",
      context: {
        exposure: "tailscale",
        tailscaleHostname: "box.tail1234.ts.net",
        dnsMode: "route53",
        hostedZoneId: "Z1234567890ABC",
      },
      message: "dnsMode",
    },
  ];

  it.each(crossFieldFailures)(
    "leaves cross-field rule to infra: $label",
    ({ context, message }) => {
      expect(contractAccepts(context)).toBe(true);
      const decoded = decodeRequest(context);
      expect(() => loadDecodedWithInjectedDeploymentId(decoded)).toThrow(
        message,
      );
      expect(() => loadContextWithInjectedDeploymentId(context)).toThrow(
        message,
      );
    },
  );

  it("resolves valid route53 and tailscale requests identically", () => {
    const route53 = decodeRequest({
      dnsMode: "route53",
      hostedZoneId: "Z1234567890ABC",
    });
    expect(loadDecodedWithInjectedDeploymentId(route53).dns).toEqual({
      mode: "route53",
      hostedZoneId: "Z1234567890ABC",
    });

    const tailscale = decodeRequest({
      exposure: "tailscale",
      tailscaleHostname: "box.tail1234.ts.net",
      tailscaleAccess: "funnel",
      tailscaleHttpsPort: "8443",
    });
    expect(loadDecodedWithInjectedDeploymentId(tailscale).tailscale).toEqual({
      hostname: "box.tail1234.ts.net",
      access: "funnel",
      httpsPort: 8443,
      authKeyParameterName: TEST_TAILSCALE_AUTH_KEY_PARAMETER_NAME,
    });
  });
});
