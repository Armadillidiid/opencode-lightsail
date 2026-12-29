#!/usr/bin/env node
import { loadConfig } from "../lib/config/load-config.ts";
import { renderTailscaleSetupScript } from "../lib/user-data/render.ts";

const usage =
  "Usage: pnpm --filter @opencode-bazook/infra run render:tailscale-setup -c key=value [--context key=value ...]\n\nRenders packages/infra/assets/tailscale-setup.sh with the same CDK context as the deployment.\nThe output matches the script installed by the bootstrap asset.\nSet CDK_DEFAULT_ACCOUNT and optionally CDK_DEFAULT_REGION in the environment.";

const parseArgs = (args: readonly string[]): Record<string, string> => {
  const context: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(usage + "\n");
      process.exit(0);
    }
    let entry: string;
    if (arg === "-c" || arg === "--context") {
      const next = args.at(index + 1);
      if (next === undefined) {
        throw new Error("Missing value for " + arg + "\n" + usage);
      }
      entry = next;
      index += 1;
    } else if (arg.startsWith("--context=")) {
      entry = arg.slice("--context=".length);
    } else if (arg.startsWith("-c=")) {
      entry = arg.slice("-c=".length);
    } else {
      throw new Error("Unknown argument " + JSON.stringify(arg) + "\n" + usage);
    }
    const separator = entry.indexOf("=");
    if (separator <= 0) {
      throw new Error(
        "Expected key=value for " + arg + ", got " + JSON.stringify(entry),
      );
    }
    context[entry.slice(0, separator)] = entry.slice(separator + 1);
  }
  return context;
};

try {
  const context = parseArgs(process.argv.slice(2));
  const config = loadConfig((key) => context[key], process.env);
  if (config.exposure !== "tailscale" || config.tailscale === undefined) {
    throw new Error(
      "render-tailscale-setup requires exposure=tailscale and tailscaleHostname",
    );
  }
  process.stdout.write(renderTailscaleSetupScript(config));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
