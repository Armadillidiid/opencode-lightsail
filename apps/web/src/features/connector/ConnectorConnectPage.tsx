import { useEffect, useState } from "react";
import { Result } from "effect";
import { ShieldCheck, Terminal } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card.tsx";
import { Separator } from "#/components/ui/separator.tsx";
import {
  buildConnectorCommand,
  defaultConnectorPort,
  defaultPackageManager,
  type PackageManagerId,
} from "./commands.ts";
import { ConnectorHelpPanel } from "./ConnectorHelpPanel.tsx";
import { ConnectorSetupCommand } from "./ConnectorSetupCommand.tsx";
import { ConnectorStatusHeader } from "./ConnectorStatusHeader.tsx";
import { ManualTokenForm } from "./ManualTokenForm.tsx";
import { connectorStatePort } from "#/lib/connector-policy.ts";
import { useCommandCopy } from "./use-command-copy.ts";
import { useConnector } from "./use-connector.ts";
import { useManualTokenForm } from "./use-manual-token-form.ts";
import { usePortInput } from "./use-port-input.ts";

export function ConnectorConnectPage() {
  const [packageManager, setPackageManager] = useState<PackageManagerId>(
    defaultPackageManager,
  );
  const portInput = usePortInput();
  const parsedPort = portInput.parsedPort;
  const healthPort = Result.isSuccess(parsedPort)
    ? parsedPort.success
    : undefined;
  const connector = useConnector();
  const { state, healthState, attempts, setHealthPort } = connector;

  useEffect(() => {
    setHealthPort(healthPort);
  }, [healthPort, setHealthPort]);

  useEffect(
    () => () => {
      setHealthPort(undefined);
    },
    [setHealthPort],
  );

  portInput.syncActivePort(connectorStatePort(state));


  const command = buildConnectorCommand(
    packageManager,
    Result.isSuccess(parsedPort) ? parsedPort.success : defaultConnectorPort,
  );
  const { copyOutcome, copy } = useCommandCopy(command);
  const form = useManualTokenForm({
    portInput,
    authenticate: connector.authenticate,
    disconnect: connector.disconnect,
  });

  const busy = state.status === "initializing" || state.status === "connecting";
  const actionHandlers = {
    check: connector.check,
    retry: connector.retry,
    disconnect: form.handleDisconnect,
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
        <ConnectorStatusHeader
          state={state}
          attempts={attempts}
          healthState={healthState}
          healthPort={healthPort}
          busy={busy}
          onCheckHealth={connector.check}
          actionHandlers={actionHandlers}
        />

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-start">
          <Card className="bg-card/90 shadow-sm backdrop-blur-sm">
            <CardHeader className="gap-1.5">
              <div className="flex items-center gap-2">
                <span className="flex size-6 items-center justify-center rounded-md bg-muted text-xs font-semibold text-muted-foreground">
                  1
                </span>
                <CardTitle>Start the Local connector</CardTitle>
              </div>
              <CardDescription>
                Run this in a terminal on the machine that hosts the connector.
                It listens only on loopback.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <ConnectorSetupCommand
                packageManager={packageManager}
                onPackageManagerChange={setPackageManager}
                command={command}
                copyOutcome={copyOutcome}
                onCopy={() => {
                  void copy();
                }}
              />

              <Separator />

              <ManualTokenForm
                tokenInput={form.tokenInput}
                onTokenChange={form.handleTokenChange}
                showToken={form.showToken}
                onToggleShowToken={form.toggleShowToken}
                tokenError={form.tokenError}
                portInput={portInput.portInput}
                onPortChange={form.handlePortChange}
                portError={form.portError}
                busy={busy}
                onSubmit={form.handleSubmit}
              />
            </CardContent>
          </Card>

          <ConnectorHelpPanel />
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-xs text-muted-foreground">
          <span>Loopback only · no cloud relay</span>
          <span>OpenCode Bazook</span>
        </footer>
      </main>
    </div>
  );
}
