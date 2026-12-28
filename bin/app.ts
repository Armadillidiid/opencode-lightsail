import { App } from "aws-cdk-lib";
import { ENVIRONMENT, envConfig } from "../lib/config/environment.ts";
import { loadConfig } from "../lib/config/load-config.ts";
import { OpenCodeBazookStack } from "../lib/stack/stack.ts";
import { resolveStackNetwork } from "../lib/stack/network.ts";

const app = new App();
const config = loadConfig((key) => app.node.tryGetContext(key));
const network = await resolveStackNetwork(config);

new OpenCodeBazookStack(app, "OpenCodeBazook", {
  config,
  network,
  env: { ...envConfig[ENVIRONMENT.PRODUCTION].env },
  description:
    "OpenCode server on EC2 in an existing VPC: SSH, SSM, and backups",
});
