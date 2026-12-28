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
import {
  ConnectorHost,
  ConnectorOrigin,
  connectorBaseUrl,
} from "@opencode-bazook/client-runtime";
import type { ConnectorActionKind } from "./presentation.ts";
import { presentConnectorStatus } from "./presentation.ts";
import { useConnector } from "./use-connector.ts";

export function ConnectorConnectPage() {
  const { state, retry, check, disconnect } = useConnector();
  const presentation = presentConnectorStatus(state);
  const actionHandlers: Record<ConnectorActionKind, () => void> = {
    check,
    retry,
    disconnect,
  };

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-6 p-6 sm:p-8">
      <header>
        <p className="text-sm text-muted-foreground">OpenCode Bazook</p>
        <h1 className="mt-1 text-3xl font-bold">Connect Local connector</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The hosted frontend connects directly to the Local connector on{" "}
          {ConnectorHost}. This page validates the token with the protected
          describe endpoint.
        </p>
      </header>

      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div>
              <CardTitle>{presentation.title}</CardTitle>
              <CardDescription>{presentation.description}</CardDescription>
            </div>
            <Badge variant={presentation.badgeVariant}>
              {presentation.badgeLabel}
            </Badge>
          </div>
        </CardHeader>

        {presentation.details !== undefined && (
          <CardContent>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">
                {presentation.details.label}
              </dt>
              <dd>{presentation.details.descriptor.name}</dd>
              <dt className="text-muted-foreground">Version</dt>
              <dd>{presentation.details.descriptor.version}</dd>
              <dt className="text-muted-foreground">Port</dt>
              <dd>{presentation.details.port}</dd>
              <dt className="text-muted-foreground">Endpoint</dt>
              <dd>{connectorBaseUrl(presentation.details.port)}</dd>
            </dl>
          </CardContent>
        )}

        {presentation.actions.length > 0 && (
          <CardFooter className="justify-end gap-2">
            {presentation.actions.map((action) => (
              <Button
                key={action.kind}
                variant={action.variant}
                type="button"
                onClick={actionHandlers[action.kind]}
              >
                {action.label}
              </Button>
            ))}
          </CardFooter>
        )}
      </Card>

      <Alert>
        <AlertTitle>Browser requirement</AlertTitle>
        <AlertDescription>
          Chrome and Edge can call the loopback HTTP connector at{" "}
          {ConnectorOrigin} from an HTTPS hosted frontend page. Safari and Brave
          may block HTTPS-to-loopback HTTP requests, and an HTTPS/TLS connector
          fallback is not available yet.
        </AlertDescription>
      </Alert>

      <div className="flex items-center justify-between gap-4 text-xs text-muted-foreground">
        <p>
          The token stays in memory and this tab&apos;s sessionStorage only. It
          is never sent to the hosted frontend server and never persisted across
          browser sessions.
        </p>
        <Link to="/" className="shrink-0 underline underline-offset-4">
          Home
        </Link>
      </div>
    </main>
  );
}
