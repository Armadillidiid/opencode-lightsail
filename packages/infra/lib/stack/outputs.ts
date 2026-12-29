import { CfnOutput } from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { ResolvedConfig } from "../config/types.ts";
import type { StackResources } from "./types.ts";

const openCodeUrl = (config: ResolvedConfig, publicIp: string): string =>
  config.exposure === "tailscale" && config.tailscale !== undefined
    ? config.tailscale.httpsPort === 443
      ? `https://${config.tailscale.hostname}`
      : `https://${config.tailscale.hostname}:${config.tailscale.httpsPort}`
    : config.tlsMode === "http"
      ? `http://${publicIp}`
      : `https://${config.hostname}`;

const hostnameOutput = (config: ResolvedConfig): string =>
  config.exposure === "tailscale" && config.tailscale !== undefined
    ? config.tailscale.hostname
    : config.hostname;

/**
 * Emits the five stack outputs: PublicIp, BucketName, Hostname, InstanceName,
 * and OpenCodeUrl. PublicIp is the Elastic IP address for internet-gateway
 * placement and an empty string for NAT placement. BucketName is the configured
 * durable bucket name and InstanceName is the configured instance name. In
 * Caddy mode OpenCodeUrl is https://<hostname> in auto TLS mode and
 * http://<PublicIp> in http mode; in Tailscale mode Hostname and OpenCodeUrl
 * use the Tailscale FQDN with an optional non-443 port for OpenCodeUrl.
 */
export const createOutputs = (
  scope: Construct,
  config: ResolvedConfig,
  resources: StackResources,
): void => {
  const publicIp =
    resources.egressKind === "igw" ? resources.eip.attrPublicIp : "";
  new CfnOutput(scope, "PublicIp", { value: publicIp });
  new CfnOutput(scope, "BucketName", { value: config.bucketName });
  new CfnOutput(scope, "Hostname", { value: hostnameOutput(config) });
  new CfnOutput(scope, "InstanceName", { value: config.instanceName });
  new CfnOutput(scope, "OpenCodeUrl", { value: openCodeUrl(config, publicIp) });
};
