export interface InstancePreset {
  readonly id: "small" | "medium" | "large";
  readonly name: string;
  readonly instanceType: string;
  readonly vcpu: number;
  readonly memoryGiB: number;
  readonly diskGiB: 80;
  readonly hourlyUsd: number;
  readonly monthlyUsd: number;
  readonly recommended: boolean;
  readonly rationale: string;
}

export const InstancePricingNote =
  "Approximate Linux on-demand us-east-1 prices (730 h/month). Prices vary by deployment region and exclude EBS and data transfer.";

const smallInstancePreset = {
  id: "small",
  name: "Small",
  instanceType: "t3.small",
  vcpu: 2,
  memoryGiB: 2,
  diskGiB: 80,
  hourlyUsd: 0.0208,
  monthlyUsd: 15.18,
  recommended: false,
  rationale: "Lowest cost for light, single-operator use.",
} as const satisfies InstancePreset;

const mediumInstancePreset = {
  id: "medium",
  name: "Medium",
  instanceType: "t3.medium",
  vcpu: 2,
  memoryGiB: 4,
  diskGiB: 80,
  hourlyUsd: 0.0416,
  monthlyUsd: 30.37,
  recommended: true,
  rationale: "Balanced default for typical OpenCode workloads.",
} as const satisfies InstancePreset;

const largeInstancePreset = {
  id: "large",
  name: "Large",
  instanceType: "t3.large",
  vcpu: 2,
  memoryGiB: 8,
  diskGiB: 80,
  hourlyUsd: 0.0832,
  monthlyUsd: 60.74,
  recommended: false,
  rationale: "More headroom for heavier sessions and builds.",
} as const satisfies InstancePreset;

export const InstancePresets = [
  smallInstancePreset,
  mediumInstancePreset,
  largeInstancePreset,
] as const satisfies readonly InstancePreset[];

export const DefaultInstancePreset = mediumInstancePreset;
export const DefaultInstanceType = DefaultInstancePreset.instanceType;

export const resolveInstancePreset = (
  instanceType: string | undefined,
): InstancePreset => {
  if (instanceType !== undefined) {
    const preset = InstancePresets.find(
      (candidate) => candidate.instanceType === instanceType,
    );
    if (preset !== undefined) {
      return preset;
    }
  }
  return DefaultInstancePreset;
};

export const formatInstanceHourlyPrice = (preset: InstancePreset): string =>
  `~$${preset.hourlyUsd.toFixed(4)}/hr`;

export const formatInstanceMonthlyPrice = (preset: InstancePreset): string =>
  `~$${preset.monthlyUsd.toFixed(2)}/mo`;
