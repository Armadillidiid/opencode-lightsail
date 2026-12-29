import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import type {
  DeploymentAccessSummary,
  DeploymentRegionSummary,
  DeploymentSubmitFailure,
  InstancePreset,
} from "../deployment-form.ts";
import { DeploymentSubmitFailureAlert } from "../DeploymentSubmitFeedback.tsx";
import type { AwsIdentityLoadState } from "../hooks/use-aws-identity.ts";
import { DeploymentStepSection } from "./DeploymentStepSection.tsx";
import { SummaryItem } from "./SummaryItem.tsx";

export interface ReviewStepProps {
  readonly instanceType: string;
  readonly selectedInstancePreset: InstancePreset;
  readonly accessSummary: DeploymentAccessSummary;
  readonly regionSummary: DeploymentRegionSummary;
  readonly identityState: AwsIdentityLoadState;
  readonly submitFailure: DeploymentSubmitFailure | undefined;
}

export function ReviewStep({
  instanceType,
  selectedInstancePreset,
  accessSummary,
  regionSummary,
  identityState,
  submitFailure,
}: ReviewStepProps) {
  return (
    <DeploymentStepSection
      id="review"
      title="Review and deploy"
      description="Confirm these settings before starting the deployment."
    >
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <SummaryItem label="Instance size">
          {selectedInstancePreset.name} ·{" "}
          <span className="font-mono text-[13px]">{instanceType}</span>
        </SummaryItem>
        <SummaryItem label="Access">
          <div className="space-y-1">
            <p>{accessSummary.heading}</p>
            <p className="font-mono text-xs text-muted-foreground">
              exposure={accessSummary.exposure} · tlsMode=
              {accessSummary.tlsMode}
            </p>
            {accessSummary.hostname !== undefined && (
              <p className="font-mono text-xs">{accessSummary.hostname}</p>
            )}
            {accessSummary.dnsMode !== undefined && (
              <p className="text-xs text-muted-foreground">
                DNS:{" "}
                {accessSummary.dnsMode === "route53" ? "Route 53" : "Manual"}
                {accessSummary.hostedZoneId !== undefined
                  ? ` · ${accessSummary.hostedZoneId}`
                  : ""}
              </p>
            )}
          </div>
        </SummaryItem>
        <SummaryItem label="Region">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p>{regionSummary.heading}</p>
              {regionSummary.region !== undefined && (
                <p className="font-mono text-[13px]">{regionSummary.region}</p>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {regionSummary.mode === "default"
                ? "Region omitted from the deployment request"
                : "Sent as an explicit region override"}
            </p>
          </div>
        </SummaryItem>
        <SummaryItem label="Stack">
          <div className="space-y-1">
            <p>Each deployment creates its own stack.</p>
            <p className="font-mono text-xs text-muted-foreground">
              OpenCodeBazook-{"<deploymentId>"}
            </p>
          </div>
        </SummaryItem>
      </dl>
      <div className="rounded-lg border border-dashed bg-background/60 p-3 text-sm text-muted-foreground">
        The OpenCode password is always auto-generated on first boot and stored
        in this deployment's Secrets parameter at{" "}
        <code className="font-mono text-[12px] text-foreground">
          /opencode-bazook/{"<deploymentId>"}/secrets.env
        </code>
        . No password is sent in the deployment request.
      </div>
      {identityState.status === "failure" && (
        <Alert variant="destructive">
          <AlertTitle>Account identity unavailable</AlertTitle>
          <AlertDescription>
            Retry loading the AWS identity before deploying.
          </AlertDescription>
        </Alert>
      )}
      {submitFailure !== undefined && (
        <DeploymentSubmitFailureAlert failure={submitFailure} />
      )}
    </DeploymentStepSection>
  );
}
