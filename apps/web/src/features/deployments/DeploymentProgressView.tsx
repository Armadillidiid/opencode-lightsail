import type { DeploymentPasswordRevealResponse } from "@opencode-bazook/contracts";
import { ArrowLeft, Plus, RefreshCw, Rocket, Trash2 } from "lucide-react";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import { DeploymentPageHeader } from "./components/DeploymentPageHeader.tsx";
import { DeploymentProgressDetails } from "./components/DeploymentProgressDetails.tsx";
import { LoadingState } from "./components/LoadingState.tsx";
import { RetryErrorAlert } from "./components/RetryErrorAlert.tsx";
import { canDeleteDeployment, deletionStateLabel } from "./deletion.ts";
import {
  deploymentProgressPresentation,
  isDeploymentPollingComplete,
  type DeploymentProgressState,
} from "./deployment-progress.ts";

export interface DeploymentProgressViewProps {
  readonly id: string;
  readonly progress: DeploymentProgressState;
  readonly onRetry: () => void;
  readonly onBackToList: () => void;
  readonly onNewDeployment: () => void;
  readonly onRevealPassword: (
    id: string,
  ) => Promise<DeploymentPasswordRevealResponse>;
  readonly onDelete: () => void;
}

export function DeploymentProgressView({
  id,
  progress,
  onRetry,
  onBackToList,
  onNewDeployment,
  onRevealPassword,
  onDelete,
}: DeploymentProgressViewProps) {
  const { snapshot, loading, polling, requestError } = progress;
  const complete =
    snapshot !== undefined && isDeploymentPollingComplete(snapshot);
  const deletable = snapshot !== undefined && canDeleteDeployment(snapshot);
  const snapshotProgress =
    snapshot === undefined
      ? undefined
      : {
          snapshot,
          presentation: deploymentProgressPresentation({
            status: snapshot.status,
            phase: snapshot.phase,
          }),
        };

  return (
    <div className="flex flex-col gap-5">
      <DeploymentPageHeader
        title="Deployment progress"
        description="Live status and events from the Local connector."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onBackToList}
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              Back to list
            </Button>
            {deletable && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={onDelete}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Delete deployment
              </Button>
            )}
            <Button type="button" size="sm" onClick={onNewDeployment}>
              <Plus className="size-3.5" aria-hidden="true" />
              New deployment
            </Button>
          </div>
        }
      />

      <Card className="bg-card/85">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-md bg-muted">
                <Rocket className="size-3.5" aria-hidden="true" />
              </span>
              <div>
                <CardTitle>Deployment</CardTitle>
                <CardDescription className="font-mono text-xs">
                  {id}
                </CardDescription>
              </div>
            </div>
            {snapshotProgress !== undefined && (
              <div className="flex items-center gap-2">
                {!complete && polling && (
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Spinner
                      className="size-3"
                      aria-label="Polling deployment progress"
                    />
                    Polling
                  </span>
                )}
                {snapshotProgress.snapshot.deletion.state !== "none" && (
                  <Badge
                    variant={
                      snapshotProgress.snapshot.deletion.state === "failed"
                        ? "destructive"
                        : "secondary"
                    }
                  >
                    {deletionStateLabel(
                      snapshotProgress.snapshot.deletion.state,
                    )}
                  </Badge>
                )}
                <Badge variant={snapshotProgress.presentation.variant}>
                  {snapshotProgress.presentation.label}
                </Badge>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {loading && snapshot === undefined ? (
            <LoadingState label="Loading deployment snapshot" />
          ) : requestError !== undefined && snapshot === undefined ? (
            <RetryErrorAlert
              title="Could not load deployment"
              message={requestError}
              onRetry={onRetry}
              icon={<RefreshCw className="size-3.5" aria-hidden="true" />}
            />
          ) : snapshot !== undefined ? (
            <DeploymentProgressDetails
              snapshot={snapshot}
              requestError={requestError}
              onRetry={onRetry}
              onRevealPassword={onRevealPassword}
            />
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
