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
 * and OpenCodeUrl. BucketName is the configured durable bucket name. In Caddy
 * mode OpenCodeUrl is https://<hostname> in auto TLS mode and http://<PublicIp>
 * in http mode; in Tailscale mode Hostname and OpenCodeUrl use the Tailscale
 * FQDN with an optional non-443 port for OpenCodeUrl. PublicIp remains the SSH
 * and manual-DNS target.
 */
export const createOutputs = (
  scope: Construct,
  config: ResolvedConfig,
  resources: StackResources,
): void => {
  const publicIp = resources.staticIp.attrIpAddress;
  new CfnOutput(scope, "PublicIp", { value: publicIp });
  new CfnOutput(scope, "BucketName", { value: resources.bucket.bucketName });
  new CfnOutput(scope, "Hostname", { value: hostnameOutput(config) });
  new CfnOutput(scope, "InstanceName", {
    value: resources.instance.instanceName,
  });
  new CfnOutput(scope, "OpenCodeUrl", { value: openCodeUrl(config, publicIp) });
};
