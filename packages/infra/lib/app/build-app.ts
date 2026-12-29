import { App } from "aws-cdk-lib";
import type { DeploymentEnvironment } from "../config/environment.ts";
import { loadConfig } from "../config/load-config.ts";
import type { ResolvedConfig } from "../config/types.ts";
import type {
  Ec2ClientLike,
  ResolvedNetwork,
} from "../network/resolve-network.ts";
import { resolveStackNetwork } from "../stack/network.ts";
import { OpenCodeBazookStack } from "../stack/stack.ts";
import { DEFAULT_CDK_CONTEXT } from "./default-context.ts";

export { DEFAULT_ASSETS_DIR } from "../user-data/assets.ts";
export { DEFAULT_CDK_CONTEXT } from "./default-context.ts";
export { CONFIG_CONTEXT_KEYS } from "../config/constants.ts";
export { loadConfig } from "../config/load-config.ts";
export type {
  ConfigEnvironment,
  ContextReader,
} from "../config/load-config.ts";
export { configSchema } from "../config/schema.ts";
export type { DeploymentEnvironment } from "../config/environment.ts";
export type { ResolvedConfig } from "../config/types.ts";
export type {
  Ec2ClientLike,
  ResolvedNetwork,
} from "../network/resolve-network.ts";

/** Explicit inputs for constructing the OpenCodeBazook stack in-process. */
export interface BuildOpenCodeBazookAppInput {
  /** CDK context values; merged over DEFAULT_CDK_CONTEXT and read by loadConfig. */
  readonly context?: Readonly<Record<string, unknown>>;
  /** Pre-resolved config; when omitted, config is derived from context + environment. */
  readonly config?: ResolvedConfig;
  /** Target AWS account and region. */
  readonly environment: DeploymentEnvironment;
  /** Injected EC2 client used for synthesis-time existing-network resolution. */
  readonly ec2Client: Ec2ClientLike;
  /** Directory containing user-data and bootstrap assets. */
  readonly assetsDir: string;
  /** Optional CDK cloud assembly output directory. */
  readonly outdir?: string;
  /** Stack construct/CloudFormation stack ID. Defaults to OpenCodeBazook. */
  readonly stackId?: string;
}

export interface BuiltOpenCodeBazookApp {
  readonly app: App;
  readonly stack: OpenCodeBazookStack;
  readonly config: ResolvedConfig;
  readonly network: ResolvedNetwork;
}

/**
 * Builds the CDK app and single OpenCodeBazook stack from explicit inputs:
 * context/config, AWS account/region, an injected EC2 client, assets directory,
 * and optional output directory. Reads no deployment environment and creates no
 * default AWS SDK client, so it can run inside another process.
 */
export const buildOpenCodeBazookApp = async (
  input: BuildOpenCodeBazookAppInput,
): Promise<BuiltOpenCodeBazookApp> => {
  const app = new App({
    context: { ...DEFAULT_CDK_CONTEXT },
    ...(input.context !== undefined
      ? { postCliContext: { ...input.context } }
      : {}),
    ...(input.outdir !== undefined ? { outdir: input.outdir } : {}),
  });

  const config =
    input.config ??
    loadConfig((key) => app.node.tryGetContext(key), {
      CDK_DEFAULT_ACCOUNT: input.environment.account,
      CDK_DEFAULT_REGION: input.environment.region,
    });

  const network = await resolveStackNetwork(config, {
    client: input.ec2Client,
  });

  const stack = new OpenCodeBazookStack(
    app,
    input.stackId ?? "OpenCodeBazook",
    {
      config,
      network,
      env: {
        account: input.environment.account,
        region: input.environment.region,
      },
      description:
        "OpenCode server on EC2 in an existing VPC: SSH, SSM, and backups",
      assetsDir: input.assetsDir,
    },
  );

  return { app, stack, config, network };
};
