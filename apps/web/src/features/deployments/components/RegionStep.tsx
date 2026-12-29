import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import type { DeploymentRegionSummary } from "../deployment-form.ts";
import type { AwsIdentityLoadState } from "../hooks/use-aws-identity.ts";
import { DeploymentStepSection } from "./DeploymentStepSection.tsx";
import { DeploymentTextField } from "./DeploymentTextField.tsx";
import { LoadingState } from "./LoadingState.tsx";
import { RetryErrorAlert } from "./RetryErrorAlert.tsx";

export interface RegionStepProps {
  readonly identityState: AwsIdentityLoadState;
  readonly region: string;
  readonly regionSummary: DeploymentRegionSummary;
  readonly regionError?: string;
  readonly onChangeRegion: (region: string) => void;
  readonly onUseDefaultRegion: () => void;
  readonly onRetryIdentity: () => void;
}

export function RegionStep({
  identityState,
  region,
  regionSummary,
  regionError,
  onChangeRegion,
  onUseDefaultRegion,
  onRetryIdentity,
}: RegionStepProps) {
  const identity =
    identityState.status === "success" ? identityState.identity : undefined;
  return (
    <DeploymentStepSection
      id="region"
      title="Region"
      description="Use the AWS account default region or enter an explicit deployment region override."
    >
      <div className="rounded-lg border bg-muted/25 p-4">
        {identityState.status === "success" ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs text-muted-foreground">
                Account default region
              </p>
              <p className="mt-0.5 font-mono text-base font-medium">
                {identityState.identity.defaultRegion}
              </p>
            </div>
            <Badge
              variant={
                regionSummary.mode === "default" ? "secondary" : "outline"
              }
            >
              {regionSummary.mode === "default" ? "In use" : "Overridden"}
            </Badge>
          </div>
        ) : identityState.status === "failure" ? (
          <RetryErrorAlert
            title="Could not load the account region"
            message={identityState.message}
            onRetry={onRetryIdentity}
          />
        ) : (
          <LoadingState label="Loading account default region" />
        )}
      </div>

      <DeploymentTextField
        id="region-override"
        label="Explicit region override (optional)"
        value={region}
        onChange={onChangeRegion}
        placeholder={
          identity === undefined
            ? "Leave blank to use account default"
            : `Use default (${identity.defaultRegion})`
        }
        error={regionError}
        help={
          identity === undefined
            ? "Leave blank to use the account default, or enter an AWS region code such as us-east-1."
            : `Leave blank to use the account default (${identity.defaultRegion}), or enter an AWS region code such as eu-west-1.`
        }
        action={
          region.trim() === "" ? undefined : (
            <Button
              type="button"
              variant="outline"
              onClick={onUseDefaultRegion}
            >
              Use account default
            </Button>
          )
        }
      />
    </DeploymentStepSection>
  );
}
