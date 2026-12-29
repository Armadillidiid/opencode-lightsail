import type {
  DeploymentPasswordRevealResponse,
  DeploymentSnapshot,
} from "@opencode-bazook/contracts";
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
  readonly onDelete?: () => void;
}

const statusVariant: Record<
  DeploymentSnapshot["status"],
  "default" | "secondary" | "destructive"
> = {
  succeeded: "default",
  failed: "destructive",
  queued: "secondary",
  running: "secondary",
};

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
            {snapshot !== undefined && (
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
                {snapshot.deletion.state !== "none" && (
                  <Badge
                    variant={
                      snapshot.deletion.state === "failed"
                        ? "destructive"
                        : "secondary"
                    }
                  >
                    {deletionStateLabel(snapshot.deletion.state)}
                  </Badge>
                )}
                <Badge variant={statusVariant[snapshot.status]}>
                  {snapshot.status}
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
