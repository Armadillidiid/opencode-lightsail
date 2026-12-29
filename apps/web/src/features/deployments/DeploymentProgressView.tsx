import type { DeploymentSnapshot } from "@opencode-bazook/contracts";
import { ArrowLeft, RefreshCw, Rocket } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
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
import {
  deploymentOutputEntries,
  deploymentPhaseLabel,
  deploymentStatusLabel,
  isTerminalDeploymentStatus,
  mergeDeploymentEvents,
  type DeploymentProgressState,
} from "./deployment-progress.ts";

export interface DeploymentProgressViewProps {
  readonly id: string;
  readonly progress: DeploymentProgressState;
  readonly onRetry: () => void;
  readonly onNewDeployment: () => void;
}

const statusVariant = (
  status: DeploymentSnapshot["status"],
): "default" | "secondary" | "destructive" => {
  switch (status) {
    case "succeeded":
      return "default";
    case "failed":
      return "destructive";
    case "queued":
    case "running":
      return "secondary";
  }
};

const eventVariant = (
  level: DeploymentSnapshot["events"][number]["level"],
): "secondary" | "outline" | "destructive" => {
  switch (level) {
    case "error":
      return "destructive";
    case "warn":
      return "outline";
    case "info":
      return "secondary";
  }
};

export function DeploymentProgressView({
  id,
  progress,
  onRetry,
  onNewDeployment,
}: DeploymentProgressViewProps) {
  const { snapshot, loading, polling, requestError } = progress;
  const terminal =
    snapshot !== undefined && isTerminalDeploymentStatus(snapshot.status);
  const events =
    snapshot === undefined ? [] : mergeDeploymentEvents([], snapshot.events);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
            Deployment
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            Deployment progress
          </h1>
          <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
            Live status and events from the Local connector.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onNewDeployment}
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          New deployment
        </Button>
      </div>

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
                {!terminal && polling && (
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Spinner
                      className="size-3"
                      aria-label="Polling deployment progress"
                    />
                    Polling
                  </span>
                )}
                <Badge variant={statusVariant(snapshot.status)}>
                  {snapshot.status}
                </Badge>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {loading && snapshot === undefined ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner
                className="size-4"
                aria-label="Loading deployment snapshot"
              />
              <span>Loading deployment snapshot…</span>
            </div>
          ) : requestError !== undefined && snapshot === undefined ? (
            <Alert variant="destructive">
              <AlertTitle>Could not load deployment</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>{requestError}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onRetry}
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          ) : snapshot !== undefined ? (
            <div className="space-y-5">
              {requestError !== undefined && (
                <Alert variant="destructive">
                  <AlertTitle>Live updates paused</AlertTitle>
                  <AlertDescription className="flex flex-wrap items-center gap-2">
                    <span>{requestError}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={onRetry}
                    >
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      Retry
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Status</dt>
                  <dd className="mt-0.5 font-medium">
                    {deploymentStatusLabel(snapshot.status)}
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">
                    Current phase
                  </dt>
                  <dd className="mt-0.5 font-medium">
                    {deploymentPhaseLabel(snapshot.phase)}{" "}
                    <span className="font-mono text-xs text-muted-foreground">
                      ({snapshot.phase})
                    </span>
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Stack</dt>
                  <dd className="mt-0.5 font-mono text-[13px]">
                    {snapshot.stackId}
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Created</dt>
                  <dd className="mt-0.5 font-mono text-[12px]">
                    {snapshot.createdAt}
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Started</dt>
                  <dd className="mt-0.5 font-mono text-[12px]">
                    {snapshot.startedAt ?? "Not started"}
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Finished</dt>
                  <dd className="mt-0.5 font-mono text-[12px]">
                    {snapshot.finishedAt ?? "Not finished"}
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Last event</dt>
                  <dd className="mt-0.5 font-mono text-[13px]">
                    {snapshot.lastSeq}
                  </dd>
                </div>
                <div className="rounded-lg border bg-muted/25 px-3 py-2">
                  <dt className="text-xs text-muted-foreground">Events</dt>
                  <dd className="mt-0.5 font-mono text-[13px]">
                    {events.length}
                  </dd>
                </div>
              </dl>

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
                <section
                  aria-labelledby="deployment-outputs-title"
                  className="space-y-3"
                >
                  <div>
                    <h2
                      id="deployment-outputs-title"
                      className="text-base font-medium"
                    >
                      Deployment outputs
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      OpenCode is ready. Use the URL below to open it.
                    </p>
                  </div>
                  {snapshot.outputs !== undefined ? (
                    <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                      {deploymentOutputEntries(snapshot.outputs).map(
                        (entry) => (
                          <div
                            key={entry.key}
                            className="rounded-lg border bg-muted/25 px-3 py-2"
                          >
                            <dt className="text-xs text-muted-foreground">
                              {entry.label}
                            </dt>
                            <dd className="mt-0.5 break-all font-mono text-[13px]">
                              {entry.href === undefined ? (
                                <span>{entry.value}</span>
                              ) : (
                                <a
                                  href={entry.href}
                                  target="_blank"
                                  rel="noreferrer noopener"
                                  className="underline underline-offset-4 hover:text-foreground"
                                >
                                  {entry.value}
                                </a>
                              )}
                            </dd>
                          </div>
                        ),
                      )}
                    </dl>
                  ) : (
                    <Alert>
                      <AlertTitle>Outputs unavailable</AlertTitle>
                      <AlertDescription>
                        The deployment succeeded, but its outputs were not
                        included in the snapshot.
                      </AlertDescription>
                    </Alert>
                  )}
                </section>
              )}

              <section
                aria-labelledby="deployment-events-title"
                className="space-y-3"
              >
                <div>
                  <h2
                    id="deployment-events-title"
                    className="text-base font-medium"
                  >
                    Event feed
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Events are ordered by sequence number.
                  </p>
                </div>
                {events.length === 0 ? (
                  <p className="rounded-lg border border-dashed bg-background/60 px-3 py-4 text-sm text-muted-foreground">
                    No events yet.
                  </p>
                ) : (
                  <ol
                    className="space-y-2"
                    aria-label="Deployment events"
                    aria-live="polite"
                  >
                    {events.map((event) => (
                      <li
                        key={event.seq}
                        className="rounded-lg border bg-muted/25 px-3 py-2 text-sm"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs text-muted-foreground">
                            #{event.seq}
                          </span>
                          <Badge variant={eventVariant(event.level)}>
                            {event.level}
                          </Badge>
                          <time
                            dateTime={event.timestamp}
                            className="font-mono text-xs text-muted-foreground"
                          >
                            {event.timestamp}
                          </time>
                        </div>
                        <p className="mt-1.5 break-words">{event.message}</p>
                      </li>
                    ))}
                  </ol>
                )}
                {snapshot.truncated && (
                  <p className="text-xs text-muted-foreground">
                    Older events were truncated by the Local connector.
                  </p>
                )}
              </section>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
