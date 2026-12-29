import { RefreshCw, Terminal, Unplug } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import { useConnector } from "#/features/connector/use-connector.ts";
import { DeploymentListScreen } from "#/features/deployments/DeploymentListScreen.tsx";

export function AuthenticatedShell({ children }: { children: ReactNode }) {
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
        {children}
      </main>
    </div>
  );
}

export function AuthenticatedApp() {
  return (
    <AuthenticatedShell>
      <DeploymentListScreen />
    </AuthenticatedShell>
  );
}
