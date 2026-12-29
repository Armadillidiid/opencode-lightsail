import type {
  DeploymentPasswordRevealResponse,
  DeploymentSnapshot,
} from "@opencode-bazook/contracts";
import { RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { deletionStateMessage, deletionStateTitle } from "../deletion.ts";
import { mergeDeploymentEvents } from "../deployment-progress.ts";
import { DeploymentEventsSection } from "./DeploymentEventsSection.tsx";
import { DeploymentOutputsSection } from "./DeploymentOutputsSection.tsx";
import { DeploymentPasswordRevealSection } from "./DeploymentPasswordRevealSection.tsx";
import { DeploymentProgressSummary } from "./DeploymentProgressSummary.tsx";
import { RetryErrorAlert } from "./RetryErrorAlert.tsx";

export interface DeploymentProgressDetailsProps {
  readonly snapshot: DeploymentSnapshot;
  readonly requestError: string | undefined;
  readonly onRetry: () => void;
  readonly onRevealPassword: (
    id: string,
  ) => Promise<DeploymentPasswordRevealResponse>;
}

export function DeploymentProgressDetails({
  snapshot,
  requestError,
  onRetry,
  onRevealPassword,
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

      {snapshot.deletion.state !== "none" && (
        <Alert
          variant={
            snapshot.deletion.state === "failed" ? "destructive" : undefined
          }
        >
          <AlertTitle>{deletionStateTitle(snapshot.deletion.state)}</AlertTitle>
          <AlertDescription className="space-y-1">
            <p>{deletionStateMessage(snapshot.deletion)}</p>
            {snapshot.deletion.error !== undefined && (
              <p>{snapshot.deletion.error.message}</p>
            )}
            {snapshot.deletion.startedAt !== null && (
              <p className="font-mono text-xs">
                Deletion started: {snapshot.deletion.startedAt}
              </p>
            )}
            {snapshot.deletion.finishedAt !== null && (
              <p className="font-mono text-xs">
                Deletion finished: {snapshot.deletion.finishedAt}
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}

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
        <>
          <DeploymentOutputsSection outputs={snapshot.outputs} />
          <DeploymentPasswordRevealSection
            key={snapshot.id}
            id={snapshot.id}
            reveal={snapshot.passwordReveal}
            onRevealPassword={onRevealPassword}
          />
        </>
      )}

      <DeploymentEventsSection events={events} truncated={snapshot.truncated} />
    </div>
  );
}
