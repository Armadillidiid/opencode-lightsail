import { useState } from "react";
import { ShieldCheck, Terminal } from "lucide-react";
import { BrowserHelpPanel } from "./BrowserHelpPanel.tsx";
import { defaultConnectorPort } from "./commands.ts";
import { ManualConnectForm } from "./ManualConnectForm.tsx";
import type { ConnectorActionKind } from "./presentation.ts";
import { connectorStatePort, visibleHealthState } from "./retry-policy.ts";
import { SetupCommandCard } from "./SetupCommandCard.tsx";
import { StatusHeader } from "./StatusHeader.tsx";
import { useConnector } from "./use-connector.ts";

export function ConnectorConnectPage() {
  const [healthPort, setHealthPort] = useState<number | undefined>(
    defaultConnectorPort,
  );
  const [formResetSignal, setFormResetSignal] = useState(0);
  const connector = useConnector({ healthPort });
  const { state, authError } = connector;

  const visibleHealth = visibleHealthState(connector.healthState, healthPort);
  const commandPort = healthPort ?? defaultConnectorPort;
  const busy = state.status === "initializing" || state.status === "connecting";

  const handleDisconnect = () => {
    setFormResetSignal((signal) => signal + 1);
    connector.clearAuthError();
    connector.disconnect();
  };

  const actionHandlers: Record<ConnectorActionKind, () => void> = {
    check: connector.check,
    retry: connector.retry,
    disconnect: handleDisconnect,
  };

  const handleTokenEdited = () => {
    if (authError?.field === "token") {
      connector.clearAuthError();
    }
  };

  const handlePortEdited = () => {
    if (authError?.field === "port") {
      connector.clearAuthError();
    }
  };

  const handleAuthenticate = (token: string, port: number) => {
    connector.authenticate(token, port);
  };

  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-background">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-[radial-gradient(60rem_24rem_at_50%_-6rem,var(--muted),transparent)]"
      />
      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-5 py-5 sm:px-8">
        <div className="flex items-center gap-2.5">
          <div className="flex size-9 items-center justify-center rounded-lg border bg-card shadow-sm">
            <Terminal className="size-4" aria-hidden="true" />
          </div>
          <div className="leading-tight">
            <p className="text-sm font-semibold tracking-tight">
              OpenCode Bazook
            </p>
            <p className="text-xs text-muted-foreground">
              Local connector bridge
            </p>
          </div>
        </div>
        <div className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
          <ShieldCheck className="size-3.5" aria-hidden="true" />
          <span>Token stays in this tab</span>
        </div>
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-5 pb-10 pt-3 sm:px-8 sm:pb-14">
        <StatusHeader
          state={state}
          attempts={connector.attempts}
          visibleHealth={visibleHealth}
          healthPort={healthPort}
          onAction={(kind) => {
            actionHandlers[kind]();
          }}
          onCheckHealth={connector.check}
        />

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-start">
          <SetupCommandCard port={commandPort}>
            <ManualConnectForm
              busy={busy}
              activePort={connectorStatePort(state)}
              authError={authError}
              resetSignal={formResetSignal}
              onPortChange={setHealthPort}
              onSubmit={handleAuthenticate}
              onTokenEdited={handleTokenEdited}
              onPortEdited={handlePortEdited}
            />
          </SetupCommandCard>

          <BrowserHelpPanel />
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-xs text-muted-foreground">
          <span>Loopback only · no cloud relay</span>
          <span>OpenCode Bazook</span>
        </footer>
      </main>
    </div>
  );
}
