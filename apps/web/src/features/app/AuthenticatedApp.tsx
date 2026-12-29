import { connectorBaseUrl } from "@opencode-bazook/client-runtime";
import {
  CheckCircle2,
  ListTodo,
  RefreshCw,
  Server,
  Terminal,
  Unplug,
} from "lucide-react";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card.tsx";
import { useConnector } from "#/features/connector/use-connector.ts";

export function AuthenticatedApp() {
  const { state, check, disconnect } = useConnector();

  if (state.status !== "connected") {
    return null;
  }

  const { descriptor, port } = state;

  return (
    <div className="relative flex min-h-screen flex-col bg-background">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(52rem_20rem_at_50%_-8rem,var(--muted),transparent)]"
      />
      <header className="relative z-10 border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-3 sm:px-8">
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 items-center justify-center rounded-lg border bg-card shadow-sm">
              <Terminal className="size-4" aria-hidden="true" />
            </div>
            <div className="leading-tight">
              <p className="text-sm font-semibold tracking-tight">
                OpenCode Bazook
              </p>
              <p className="text-xs text-muted-foreground">
                Application console
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className="h-7 gap-1.5 border-emerald-500/30 bg-emerald-500/10 px-2.5 text-emerald-700 dark:text-emerald-400"
            >
              <span
                className="inline-block size-1.5 rounded-full bg-emerald-500"
                aria-hidden="true"
              />
              Connector session
              <span className="text-muted-foreground">·</span>
              <span className="font-mono text-[11px]">
                {descriptor.name} {descriptor.version}
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="font-mono text-[11px]">:{port}</span>
            </Badge>
            <Button type="button" variant="outline" size="sm" onClick={check}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Check connection
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={disconnect}
            >
              <Unplug className="size-3.5" aria-hidden="true" />
              Disconnect
            </Button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-5 py-8 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
              Authenticated app
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
              Tasks
            </h1>
            <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
              Connected to your Local connector. Sessions and tasks managed by
              OpenCode will live here.
            </p>
          </div>
        </div>

        <Card size="sm" className="bg-card/85">
          <CardHeader>
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-md bg-muted">
                <Server className="size-3.5" aria-hidden="true" />
              </span>
              <div>
                <CardTitle>Connector session</CardTitle>
                <CardDescription>
                  Active connection from this tab to your Local connector.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border bg-muted/25 px-3 py-2">
                <dt className="text-xs text-muted-foreground">Connector</dt>
                <dd className="mt-0.5 font-medium">{descriptor.name}</dd>
              </div>
              <div className="rounded-lg border bg-muted/25 px-3 py-2">
                <dt className="text-xs text-muted-foreground">Version</dt>
                <dd className="mt-0.5 font-medium">{descriptor.version}</dd>
              </div>
              <div className="rounded-lg border bg-muted/25 px-3 py-2">
                <dt className="text-xs text-muted-foreground">Port</dt>
                <dd className="mt-0.5 font-mono text-[13px]">{port}</dd>
              </div>
              <div className="rounded-lg border bg-muted/25 px-3 py-2">
                <dt className="text-xs text-muted-foreground">Endpoint</dt>
                <dd className="mt-0.5 truncate font-mono text-[13px]">
                  {connectorBaseUrl(port)}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <Card className="flex flex-1 flex-col border-dashed bg-card/60 shadow-none">
          <CardContent className="flex min-h-72 flex-1 flex-col items-center justify-center gap-3 px-6 py-14 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl border bg-muted/60">
              <ListTodo className="size-5" aria-hidden="true" />
            </div>
            <div className="flex items-center gap-1.5">
              <CheckCircle2
                className="size-3.5 text-emerald-600 dark:text-emerald-400"
                aria-hidden="true"
              />
              <span className="text-xs font-medium text-muted-foreground">
                Connector session active
              </span>
            </div>
            <h2 className="text-lg font-medium">No tasks yet</h2>
            <p className="max-w-md text-sm leading-relaxed text-muted-foreground">
              This authenticated application is ready. Task creation, OpenCode
              sessions, and connector-backed actions will appear here in
              upcoming slices.
            </p>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
