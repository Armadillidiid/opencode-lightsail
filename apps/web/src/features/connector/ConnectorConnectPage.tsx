import { Link } from "@tanstack/react-router";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "#/components/ui/card.tsx";
import type { ConnectorState, DisconnectedNotice } from "./model.ts";
import { useConnector } from "./use-connector.ts";

type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

interface StatusView {
  readonly badgeLabel: string;
  readonly badgeVariant: BadgeVariant;
  readonly title: string;
  readonly description: string;
}

const disconnectedDescription = (notice?: DisconnectedNotice): string => {
  switch (notice) {
    case "malformed-fragment":
      return "This connect link is malformed. Run the Local connector again and open the new link it prints.";
    case "invalid-token-fragment":
      return "This connect link has an invalid token format. Run the Local connector again and open the new link it prints.";
    case "invalid-port-fragment":
      return "This connect link has an invalid port. Run the Local connector again and open the new link it prints.";
    case "unexpected-error":
      return "Something went wrong while starting the connector client. Reload the page and open a fresh connect link.";
    case undefined:
      return "Run the Local connector in a terminal and open the connect link it prints. The token arrives in the URL fragment and is removed before any network request.";
  }
};

const statusView = (state: ConnectorState): StatusView => {
  switch (state.status) {
    case "initializing":
      return {
        badgeLabel: "Starting",
        badgeVariant: "secondary",
        title: "Preparing connector request",
        description:
          "Reading the connect link or this tab's saved session. No request is sent until the URL fragment is removed.",
      };
    case "connecting":
      return {
        badgeLabel: "Connecting",
        badgeVariant: "secondary",
        title: state.previous
          ? "Checking the Local connector connection"
          : "Connecting to the Local connector",
        description: `Calling the protected describe endpoint on port ${state.port}.`,
      };
    case "connected":
      return {
        badgeLabel: "Connected",
        badgeVariant: "default",
        title: "Connected to the Local connector",
        description:
          "The bearer token was accepted by the protected describe endpoint.",
      };
    case "unreachable":
      return {
        badgeLabel: state.reason === "timeout" ? "Timed out" : "Not running",
        badgeVariant: "destructive",
        title:
          state.reason === "timeout"
            ? "Connector timed out"
            : "Connector not running",
        description: `Could not reach the Local connector at http://127.0.0.1:${state.port}. Start the Local connector in a terminal, then retry.`,
      };
    case "invalid-token":
      return {
        badgeLabel: "Invalid token",
        badgeVariant: "destructive",
        title: "Invalid connector token",
        description:
          "The connector rejected the bearer token (HTTP 401). It may have restarted and rotated its token. Run the connector again and open the new connect link it prints.",
      };
    case "forbidden":
      return {
        badgeLabel: "Origin rejected",
        badgeVariant: "destructive",
        title: "Web origin not allowed",
        description:
          "The connector rejected this web origin (HTTP 403). Open the app from a configured allowed origin.",
      };
    case "protocol-error":
      return {
        badgeLabel: "Unexpected response",
        badgeVariant: "destructive",
        title: "Unexpected connector response",
        description:
          "The Local connector returned a response this app could not understand. Check that the connector and web app versions match, then retry.",
      };
    case "connection-lost":
      return {
        badgeLabel: "Connection lost",
        badgeVariant: "destructive",
        title: "Connection lost",
        description: `Lost contact with the Local connector on port ${state.port}. Make sure it is still running, then reconnect.`,
      };
    case "disconnected":
      return {
        badgeLabel: "Not connected",
        badgeVariant: "outline",
        title: "Not connected",
        description: disconnectedDescription(state.notice),
      };
  }
};

export function ConnectorConnectPage() {
  const { state, retry, check, disconnect } = useConnector();
  const view = statusView(state);
  const connectedInfo =
    state.status === "connected" || state.status === "connection-lost"
      ? state
      : undefined;
  const canRetry =
    state.status === "unreachable" ||
    state.status === "connection-lost" ||
    state.status === "protocol-error" ||
    state.status === "forbidden";
  const canCheck = state.status === "connected";
  const canDisconnect =
    canCheck || canRetry || state.status === "invalid-token";

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-6 p-6 sm:p-8">
      <header>
        <p className="text-sm text-muted-foreground">OpenCode Bazook</p>
        <h1 className="mt-1 text-3xl font-bold">Connect Local connector</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The hosted web app connects directly to the Local connector on
          127.0.0.1. This page validates the token with the protected describe
          endpoint.
        </p>
      </header>

      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div>
              <CardTitle>{view.title}</CardTitle>
              <CardDescription>{view.description}</CardDescription>
            </div>
            <Badge variant={view.badgeVariant}>{view.badgeLabel}</Badge>
          </div>
        </CardHeader>

        {connectedInfo !== undefined && (
          <CardContent>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">
                {state.status === "connection-lost"
                  ? "Last known connector"
                  : "Connector"}
              </dt>
              <dd>{connectedInfo.descriptor.name}</dd>
              <dt className="text-muted-foreground">Version</dt>
              <dd>{connectedInfo.descriptor.version}</dd>
              <dt className="text-muted-foreground">Port</dt>
              <dd>{connectedInfo.port}</dd>
              <dt className="text-muted-foreground">Endpoint</dt>
              <dd>http://127.0.0.1:{connectedInfo.port}</dd>
            </dl>
          </CardContent>
        )}

        {(canRetry || canCheck || canDisconnect) && (
          <CardFooter className="justify-end gap-2">
            {canCheck && (
              <Button variant="outline" type="button" onClick={check}>
                Check connection
              </Button>
            )}
            {canRetry && (
              <Button type="button" onClick={retry}>
                {state.status === "connection-lost" ? "Reconnect" : "Retry"}
              </Button>
            )}
            {canDisconnect && (
              <Button variant="outline" type="button" onClick={disconnect}>
                {state.status === "invalid-token" ? "Clear" : "Disconnect"}
              </Button>
            )}
          </CardFooter>
        )}
      </Card>

      <Alert>
        <AlertTitle>Browser requirement</AlertTitle>
        <AlertDescription>
          Chrome and Edge can call the loopback HTTP connector at
          http://127.0.0.1 from an HTTPS hosted page. Safari and Brave may block
          HTTPS-to-loopback HTTP requests, and an HTTPS/TLS connector fallback
          is not available yet.
        </AlertDescription>
      </Alert>

      <div className="flex items-center justify-between gap-4 text-xs text-muted-foreground">
        <p>
          The token stays in memory and this tab&apos;s sessionStorage only. It
          is never sent to the hosted server and never persisted across browser
          sessions.
        </p>
        <Link to="/" className="shrink-0 underline underline-offset-4">
          Home
        </Link>
      </div>
    </main>
  );
}
