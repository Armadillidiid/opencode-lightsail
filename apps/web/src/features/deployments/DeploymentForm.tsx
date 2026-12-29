import { ArrowLeft, ArrowRight } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { Button } from "#/components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "#/components/ui/card.tsx";
import { AccessStep } from "./components/AccessStep.tsx";
import { DeploymentIdentityCard } from "./components/DeploymentIdentityCard.tsx";
import { DeploymentPageHeader } from "./components/DeploymentPageHeader.tsx";
import { DeploymentStepper } from "./components/DeploymentStepper.tsx";
import { RegionStep } from "./components/RegionStep.tsx";
import { ReviewStep } from "./components/ReviewStep.tsx";
import { SizeStep } from "./components/SizeStep.tsx";
import { accessModeOf } from "./deployment-form.ts";
import { DeploymentSubmitButton } from "./DeploymentSubmitFeedback.tsx";
import { useDeploymentForm } from "./hooks/use-deployment-form.ts";

export function DeploymentForm() {
  const form = useDeploymentForm();

  return (
    <div className="flex flex-col gap-5">
      <DeploymentPageHeader
        title="Deploy OpenCode"
        description="Configure one AWS deployment through the Local connector."
      />

      <DeploymentIdentityCard
        state={form.identityState}
        onRetry={form.retryIdentity}
      />

      <Card className="bg-card/85">
        <CardHeader className="gap-3">
          <DeploymentStepper currentStep={form.state.step} />
        </CardHeader>

        <CardContent className="flex flex-col gap-5">
          {form.state.step === "size" && (
            <SizeStep
              instanceType={form.state.instanceType}
              onSelectInstanceType={form.handleSelectInstanceType}
            />
          )}

          {form.state.step === "access" && (
            <AccessStep
              accessMode={accessModeOf(form.state)}
              hostname={form.state.hostname}
              hostnameError={form.hostnameError}
              dnsMode={form.state.dnsMode}
              hostedZoneId={form.state.hostedZoneId}
              hostedZoneIdError={form.hostedZoneIdError}
              onSelectAccessMode={form.handleSelectAccessMode}
              onHostnameChange={form.handleHostnameChange}
              onDnsModeChange={form.handleDnsModeChange}
              onHostedZoneIdChange={form.handleHostedZoneIdChange}
            />
          )}

          {form.state.step === "region" && (
            <RegionStep
              identityState={form.identityState}
              region={form.state.region}
              regionSummary={form.regionSummary}
              regionError={form.regionError}
              onChangeRegion={form.handleRegionChange}
              onUseDefaultRegion={form.handleUseDefaultRegion}
              onRetryIdentity={form.retryIdentity}
            />
          )}

          {form.state.step === "review" && (
            <ReviewStep
              instanceType={form.state.instanceType}
              selectedInstancePreset={form.selectedInstancePreset}
              accessSummary={form.accessSummary}
              regionSummary={form.regionSummary}
              identityState={form.identityState}
              submitFailure={form.submitFailure}
            />
          )}

          {form.state.step !== "review" && form.otherStepErrors.length > 0 && (
            <Alert variant="destructive">
              <AlertTitle>Check this step</AlertTitle>
              <AlertDescription>
                {form.otherStepErrors.map((error) => error.message).join(" ")}
              </AlertDescription>
            </Alert>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={form.handleBack}
              disabled={form.state.step === "size" || form.submitting}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              Back
            </Button>
            {form.state.step === "review" ? (
              <DeploymentSubmitButton
                submitting={form.submitting}
                disabled={!form.identityAvailable}
                onDeploy={form.handleSubmit}
              />
            ) : (
              <Button type="button" onClick={form.handleNext}>
                Next
                <ArrowRight className="size-4" aria-hidden="true" />
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
