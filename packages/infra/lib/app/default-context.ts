import cdkConfig from "../../cdk.json" with { type: "json" };

/**
 * Default CDK feature-flag context from cdk.json, available to both CLI and
 * in-process synthesis. Explicit caller context merges on top.
 */
export const DEFAULT_CDK_CONTEXT: Readonly<Record<string, unknown>> =
  Object.freeze({ ...cdkConfig.context });
