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

export interface DeploymentProgressInput {
  readonly status: DeploymentStatus;
  readonly phase: DeploymentPhase;
}

const runningProgressLabel = (phase: DeploymentPhase): string => {
  switch (phase) {
    case "queued":
      return "Starting up";
    case "bootstrapping":
      return "Preparing AWS account";
    case "synthesizing":
      return "Preparing deployment";
    case "deploying":
      return "Creating your server";
    case "finalizing":
      return "Finishing up";
  }
};

export const deploymentProgressPresentation = ({
  status,
  phase,
}: DeploymentProgressInput): DeploymentProgressPresentation => {
  switch (status) {
    case "queued":
      return { label: "Queued", variant: "secondary" };
    case "running":
      return { label: runningProgressLabel(phase), variant: "secondary" };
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
