import type { DeploymentSummary } from "@opencode-bazook/contracts";
import {
  ChevronRight,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Rocket,
  Trash2,
} from "lucide-react";
import type { MouseEvent } from "react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardTitle,
} from "#/components/ui/card.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import { DeploymentPageHeader } from "./components/DeploymentPageHeader.tsx";
import { LoadingState } from "./components/LoadingState.tsx";
import { RetryErrorAlert } from "./components/RetryErrorAlert.tsx";
import { canDeleteDeploymentSummary } from "./deletion.ts";
import {
  sortDeploymentSummaries,
  type DeploymentListState,
} from "./deployment-list.ts";
import { deploymentDetailsPath } from "./deployment-routes.ts";
import {
  deploymentPhaseLabel,
  deploymentStatusLabel,
} from "./deployment-progress.ts";

export interface DeploymentListViewProps {
  readonly state: DeploymentListState;
  readonly onRetry: () => void;
  readonly onCreate: () => void;
  readonly onOpenDeployment: (id: string) => void;
  readonly onDelete?: (id: string) => void;
}

const statusVariant: Record<
  DeploymentSummary["status"],
  "default" | "secondary" | "destructive"
> = {
  succeeded: "default",
  failed: "destructive",
  queued: "secondary",
  running: "secondary",
};

const shouldHandleNavigation = (
  event: MouseEvent<HTMLAnchorElement>,
): boolean =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

const NewDeploymentButton = ({
  onCreate,
}: {
  readonly onCreate: () => void;
}) => (
  <Button type="button" size="sm" onClick={onCreate}>
    <Plus className="size-3.5" aria-hidden="true" />
    New deployment
  </Button>
);

export function DeploymentListView({
  state,
  onRetry,
  onCreate,
  onOpenDeployment,
  onDelete,
}: DeploymentListViewProps) {
  const deployments =
    state.deployments === undefined
      ? undefined
      : sortDeploymentSummaries(state.deployments);
  const populated = deployments !== undefined && deployments.length > 0;

  return (
    <div className="flex flex-col gap-5">
      <DeploymentPageHeader
        title="Deployments"
        description="Track deployment attempts from the Local connector."
        action={
          populated ? <NewDeploymentButton onCreate={onCreate} /> : undefined
        }
      />

      {state.requestError !== undefined && (
        <RetryErrorAlert
          title="Could not load deployments"
          message={state.requestError}
          onRetry={onRetry}
          icon={<RefreshCw className="size-3.5" aria-hidden="true" />}
        />
      )}

      {state.loading && deployments === undefined ? (
        <Card className="bg-card/85">
          <CardContent>
            <LoadingState label="Loading deployments" />
          </CardContent>
        </Card>
      ) : null}

      {deployments !== undefined && deployments.length === 0 ? (
        <Card className="bg-card/85">
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <div className="flex size-11 items-center justify-center rounded-xl border bg-muted">
              <Rocket className="size-5" aria-hidden="true" />
            </div>
            <div>
              <CardTitle>No deployments yet</CardTitle>
              <CardDescription className="mt-1 max-w-md">
                Create a deployment to provision OpenCode on AWS through your
                Local connector.
              </CardDescription>
            </div>
            <NewDeploymentButton onCreate={onCreate} />
          </CardContent>
        </Card>
      ) : null}

      {populated ? (
        <ul className="flex flex-col gap-3">
          {deployments.map((deployment) => {
            const deletable = canDeleteDeploymentSummary(deployment);
            const deletion = deployment.deletion;
            return (
              <li key={deployment.id}>
                <div className="rounded-xl bg-card p-4 text-sm text-card-foreground shadow-xs ring-1 ring-foreground/10 transition-colors hover:bg-muted/40 focus-within:ring-2 focus-within:ring-ring/50">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <a
                      href={deploymentDetailsPath(deployment.id)}
                      aria-label={`View deployment ${deployment.id}`}
                      onClick={(event) => {
                        if (!shouldHandleNavigation(event)) {
                          return;
                        }
                        event.preventDefault();
                        onOpenDeployment(deployment.id);
                      }}
                      className="block min-w-0 flex-1 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={statusVariant[deployment.status]}>
                              {deploymentStatusLabel(deployment.status)}
                            </Badge>
                            <span className="font-medium">
                              {deploymentPhaseLabel(deployment.phase)}
                            </span>
                            <span className="font-mono text-xs text-muted-foreground">
                              ({deployment.phase})
                            </span>
                            {deletion.state === "deleting" && (
                              <Badge variant="secondary" className="gap-1">
                                <Spinner
                                  className="size-3"
                                  aria-label="Deleting deployment"
                                />
                                Deleting
                              </Badge>
                            )}
                            {deletion.state === "failed" && (
                              <Badge variant="destructive">
                                Deletion failed
                              </Badge>
                            )}
                          </div>
                          <div className="space-y-1">
                            <p>
                              <span className="text-muted-foreground">
                                Stack{" "}
                              </span>
                              <span className="font-mono break-all">
                                {deployment.stackId}
                              </span>
                            </p>
                            <p>
                              <span className="text-muted-foreground">
                                Deployment{" "}
                              </span>
                              <span className="font-mono break-all">
                                {deployment.id}
                              </span>
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-col items-start gap-2 sm:items-end">
                          <p className="text-xs text-muted-foreground">
                            Created{" "}
                            <time
                              dateTime={deployment.createdAt}
                              className="font-mono"
                            >
                              {deployment.createdAt}
                            </time>
                          </p>
                          <span className="inline-flex items-center gap-1 text-xs font-medium">
                            View details
                            <ChevronRight
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          </span>
                        </div>
                      </div>
                    </a>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Actions for deployment ${deployment.id}`}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          variant="destructive"
                          disabled={!deletable}
                          onClick={() => {
                            onDelete?.(deployment.id);
                          }}
                        >
                          <Trash2 aria-hidden="true" />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  {deletion.state === "failed" && (
                    <Alert variant="destructive" className="mt-3">
                      <AlertTitle>Deletion failed</AlertTitle>
                      <AlertDescription>
                        {deletion.error?.message ??
                          "CloudFormation stack deletion failed. Retry deletion."}
                      </AlertDescription>
                    </Alert>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
