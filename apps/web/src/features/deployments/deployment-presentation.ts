import type {
  DeploymentErrorKind,
  DeploymentOutputs,
  DeploymentPhase,
  DeploymentStatus,
} from "@opencode-bazook/contracts";

export type DeploymentStatusBadgeVariant =
  | "default"
  | "secondary"
  | "destructive";

export interface DeploymentProgressPresentation {
  readonly label: string;
  readonly variant: DeploymentStatusBadgeVariant;
}

const runningProgressPresentation = (
  phase: DeploymentPhase,
): DeploymentProgressPresentation => {
  switch (phase) {
    case "queued":
      return { label: "Starting up", variant: "secondary" };
    case "bootstrapping":
      return { label: "Preparing AWS account", variant: "secondary" };
    case "synthesizing":
      return { label: "Preparing deployment", variant: "secondary" };
    case "deploying":
      return { label: "Creating your server", variant: "secondary" };
    case "finalizing":
      return { label: "Finishing up", variant: "secondary" };
  }
};

export const deploymentProgressPresentation = (
  status: DeploymentStatus,
  phase: DeploymentPhase,
): DeploymentProgressPresentation => {
  switch (status) {
    case "queued":
      return { label: "Queued", variant: "secondary" };
    case "running":
      return runningProgressPresentation(phase);
    case "succeeded":
      return { label: "Ready", variant: "default" };
    case "failed":
      return { label: "Failed", variant: "destructive" };
  }
};

export const deploymentFailureContext = (
  kind: DeploymentErrorKind | undefined,
): string | undefined => {
  if (kind === undefined) {
    return undefined;
  }
  switch (kind) {
    case "bootstrap":
      return "Failed while preparing the AWS account.";
    case "synth":
      return "Failed while preparing the deployment.";
    case "deploy":
      return "Failed while creating your server.";
    case "outputs":
      return "Your server was created, but its details could not be retrieved.";
    case "delete":
      return "Failed while removing the deployment.";
  }
};

export const safeDeploymentUrl = (value: string): string | undefined => {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return value;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

export interface DeploymentOutputEntry {
  readonly key: keyof DeploymentOutputs;
  readonly label: string;
  readonly value: string;
  readonly href?: string;
}

const deploymentOutputFields = [
  { key: "OpenCodeUrl", label: "OpenCode URL", link: true },
  { key: "PublicIp", label: "Public IP", link: false },
  { key: "Hostname", label: "Hostname", link: false },
  { key: "InstanceName", label: "Instance name", link: false },
  { key: "BucketName", label: "Bucket name", link: false },
] as const satisfies ReadonlyArray<{
  readonly key: keyof DeploymentOutputs;
  readonly label: string;
  readonly link: boolean;
}>;

export const deploymentOutputEntries = (
  outputs: DeploymentOutputs,
): ReadonlyArray<DeploymentOutputEntry> =>
  deploymentOutputFields.map(({ key, label, link }) => {
    const value = outputs[key];
    const href = link ? safeDeploymentUrl(value) : undefined;
    return {
      key,
      label,
      value,
      ...(href === undefined ? {} : { href }),
    };
  });
