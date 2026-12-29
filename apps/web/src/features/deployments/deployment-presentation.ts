import type {
  DeploymentOutputs,
  DeploymentPhase,
  DeploymentStatus,
} from "@opencode-bazook/contracts";

export type DeploymentStatusBadgeVariant =
  | "default"
  | "secondary"
  | "destructive";

const deploymentStatusBadgeVariants: Record<
  DeploymentStatus,
  DeploymentStatusBadgeVariant
> = {
  succeeded: "default",
  failed: "destructive",
  queued: "secondary",
  running: "secondary",
};

export const deploymentStatusVariant = (
  status: DeploymentStatus,
): DeploymentStatusBadgeVariant => deploymentStatusBadgeVariants[status];

export const deploymentStatusLabel = (status: DeploymentStatus): string => {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "succeeded":
      return "Succeeded";
    case "failed":
      return "Failed";
  }
};

export const deploymentPhaseLabel = (phase: DeploymentPhase): string => {
  switch (phase) {
    case "queued":
      return "Queued";
    case "bootstrapping":
      return "Bootstrapping";
    case "synthesizing":
      return "Synthesizing";
    case "deploying":
      return "Deploying";
    case "finalizing":
      return "Finalizing";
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
