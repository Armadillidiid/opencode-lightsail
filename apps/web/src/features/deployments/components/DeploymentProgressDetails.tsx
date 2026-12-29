import type { DeploymentSnapshot } from "@opencode-bazook/contracts";
import { RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { mergeDeploymentEvents } from "../deployment-progress.ts";
import { DeploymentEventsSection } from "./DeploymentEventsSection.tsx";
import { DeploymentOutputsSection } from "./DeploymentOutputsSection.tsx";
import { DeploymentProgressSummary } from "./DeploymentProgressSummary.tsx";
import { RetryErrorAlert } from "./RetryErrorAlert.tsx";

export interface DeploymentProgressDetailsProps {
  readonly snapshot: DeploymentSnapshot;
  readonly requestError: string | undefined;
  readonly onRetry: () => void;
}

export function DeploymentProgressDetails({
  snapshot,
  requestError,
  onRetry,
}: DeploymentProgressDetailsProps) {
  const events = mergeDeploymentEvents([], snapshot.events);
  return (
    <div className="space-y-5">
      {requestError !== undefined && (
        <RetryErrorAlert
          title="Live updates paused"
          message={requestError}
          onRetry={onRetry}
          icon={<RefreshCw className="size-3.5" aria-hidden="true" />}
        />
      )}

      <DeploymentProgressSummary
        snapshot={snapshot}
        eventCount={events.length}
      />

      {snapshot.status === "failed" && (
        <Alert variant="destructive">
          <AlertTitle>Deployment failed</AlertTitle>
          <AlertDescription className="space-y-1">
            <p>
              {snapshot.error?.message ??
                "The deployment failed without error details."}
            </p>
            {snapshot.error?.kind !== undefined && (
              <p className="font-mono text-xs">
                Failure stage: {snapshot.error.kind}
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}

      {snapshot.status === "succeeded" && (
        <DeploymentOutputsSection outputs={snapshot.outputs} />
      )}

      <DeploymentEventsSection events={events} truncated={snapshot.truncated} />
    </div>
  );
}
