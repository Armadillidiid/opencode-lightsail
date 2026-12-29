import { Check } from "lucide-react";
import { Badge } from "#/components/ui/badge.tsx";
import {
  formatInstanceHourlyPrice,
  formatInstanceMonthlyPrice,
  InstancePricingNote,
  InstancePresets,
  resolveInstancePreset,
} from "../deployment-form.ts";
import { DeploymentStepSection } from "./DeploymentStepSection.tsx";
import { SelectableCard } from "./SelectableCard.tsx";

export interface SizeStepProps {
  readonly instanceType: string;
  readonly onSelectInstanceType: (instanceType: string) => void;
}

export function SizeStep({
  instanceType,
  onSelectInstanceType,
}: SizeStepProps) {
  const selectedPreset = resolveInstancePreset(instanceType);
  return (
    <DeploymentStepSection
      id="size"
      title="Instance size"
      description="Choose an x86_64 preset. Every preset uses a fixed 80 GiB root disk."
    >
      <fieldset
        aria-describedby="size-pricing-note"
        className="m-0 grid min-w-0 gap-3 border-0 p-0 sm:grid-cols-3"
      >
        <legend className="sr-only">Instance size presets</legend>
        {InstancePresets.map((preset) => {
          const isSelected =
            preset.instanceType === selectedPreset.instanceType;
          return (
            <SelectableCard
              key={preset.id}
              selected={isSelected}
              onSelect={() => onSelectInstanceType(preset.instanceType)}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="font-medium">{preset.name}</p>
                    {isSelected && (
                      <Check
                        className="size-3.5 text-primary"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <p className="mt-0.5 font-mono text-sm text-muted-foreground">
                    {preset.instanceType}
                  </p>
                </div>
                {preset.recommended && (
                  <Badge variant="secondary" className="shrink-0">
                    Default · Recommended
                  </Badge>
                )}
              </div>
              <p className="font-mono text-xs text-foreground/90">
                {preset.vcpu} vCPU · {preset.memoryGiB} GiB RAM ·{" "}
                {preset.diskGiB} GiB fixed disk
              </p>
              <p className="text-xs text-muted-foreground">
                {preset.rationale}
              </p>
              <div className="mt-auto space-y-1">
                <p className="font-mono text-xs font-medium">
                  {formatInstanceHourlyPrice(preset)} ·{" "}
                  {formatInstanceMonthlyPrice(preset)}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Approximate us-east-1 · Linux on-demand
                </p>
              </div>
            </SelectableCard>
          );
        })}
      </fieldset>
      <p id="size-pricing-note" className="text-xs text-muted-foreground">
        {InstancePricingNote}
      </p>
    </DeploymentStepSection>
  );
}
