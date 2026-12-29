import { useEffect, useMemo, useState } from "react";
import type { SubmitEvent } from "react";
import { Eye, EyeOff, KeyRound } from "lucide-react";
import { Button } from "#/components/ui/button.tsx";
import { Input } from "#/components/ui/input.tsx";
import { Label } from "#/components/ui/label.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import type { ConnectorAuthValidationError } from "#/lib/connector-state.ts";
import { defaultConnectorPort, parseConnectorPortInput } from "./commands.ts";

export interface ManualConnectFormProps {
  readonly busy: boolean;
  readonly activePort: number | undefined;
  readonly authError: ConnectorAuthValidationError | undefined;
  readonly resetSignal: number;
  readonly onPortChange: (port: number | undefined) => void;
  readonly onSubmit: (token: string, port: number) => void;
  readonly onTokenEdited: () => void;
  readonly onPortEdited: () => void;
}

export function ManualConnectForm({
  busy,
  activePort,
  authError,
  resetSignal,
  onPortChange,
  onSubmit,
  onTokenEdited,
  onPortEdited,
}: ManualConnectFormProps) {
  const [tokenInput, setTokenInput] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [portInput, setPortInput] = useState(String(defaultConnectorPort));
  const [localPortError, setLocalPortError] = useState<string | undefined>();
  const [syncedActivePort, setSyncedActivePort] = useState<
    number | undefined
  >();
  const [lastResetSignal, setLastResetSignal] = useState(resetSignal);

  const parsedPort = useMemo(
    () => parseConnectorPortInput(portInput),
    [portInput],
  );

  useEffect(() => {
    onPortChange(parsedPort.ok ? parsedPort.port : undefined);
  }, [parsedPort, onPortChange]);

  if (resetSignal !== lastResetSignal) {
    setLastResetSignal(resetSignal);
    setTokenInput("");
    setShowToken(false);
    setLocalPortError(undefined);
  }

  if (activePort !== undefined && activePort !== syncedActivePort) {
    setSyncedActivePort(activePort);
    setPortInput(String(activePort));
    setLocalPortError(undefined);
  }

  const tokenError =
    authError?.field === "token" ? authError.message : undefined;
  const portError =
    localPortError ??
    (authError?.field === "port" ? authError.message : undefined);

  const handleTokenChange = (value: string) => {
    setTokenInput(value);
    onTokenEdited();
  };

  const handlePortChange = (value: string) => {
    setPortInput(value);
    setLocalPortError(undefined);
    onPortEdited();
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = parseConnectorPortInput(portInput);
    if (!parsed.ok) {
      setLocalPortError(parsed.message);
      return;
    }
    setLocalPortError(undefined);
    onSubmit(tokenInput.trim(), parsed.port);
  };

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="flex flex-col gap-4"
      aria-busy={busy}
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <span className="flex size-6 items-center justify-center rounded-md bg-muted text-xs font-semibold text-muted-foreground">
            2
          </span>
          <h2 className="text-base font-medium">Connect with a token</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          The connector prints a token and a connect link when it starts. Paste
          the token here if you didn&apos;t open the link.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="connector-token">Connector token</Label>
        <div className="relative">
          <Input
            id="connector-token"
            name="connector-token"
            type={showToken ? "text" : "password"}
            value={tokenInput}
            onChange={(event) => {
              handleTokenChange(event.target.value);
            }}
            placeholder="Paste the token printed by the connector"
            className="h-9 pr-10 font-mono text-[13px]"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={tokenError !== undefined}
            aria-describedby={
              tokenError === undefined ? undefined : "connector-token-error"
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
            onClick={() => {
              setShowToken((visible) => !visible);
            }}
            aria-label={showToken ? "Hide token" : "Show token"}
            aria-pressed={showToken}
          >
            {showToken ? (
              <EyeOff className="size-3.5" aria-hidden="true" />
            ) : (
              <Eye className="size-3.5" aria-hidden="true" />
            )}
          </Button>
        </div>
        {tokenError !== undefined && (
          <p
            id="connector-token-error"
            role="alert"
            className="text-xs text-destructive"
          >
            {tokenError}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="connector-port">Port</Label>
          <span className="text-xs text-muted-foreground">
            Default {defaultConnectorPort}
          </span>
        </div>
        <Input
          id="connector-port"
          name="connector-port"
          value={portInput}
          onChange={(event) => {
            handlePortChange(event.target.value);
          }}
          inputMode="numeric"
          pattern="[0-9]*"
          placeholder={String(defaultConnectorPort)}
          className="h-9 max-w-48 font-mono text-[13px]"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={portError !== undefined}
          aria-describedby={
            portError === undefined ? undefined : "connector-port-error"
          }
        />
        {portError !== undefined && (
          <p
            id="connector-port-error"
            role="alert"
            className="text-xs text-destructive"
          >
            {portError}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Button type="submit" className="h-9 w-full" disabled={busy}>
          {busy ? (
            <Spinner className="size-4" aria-label="Connecting" />
          ) : (
            <KeyRound className="size-4" aria-hidden="true" />
          )}
          {busy ? "Connecting…" : "Connect"}
        </Button>
        <p className="text-xs text-muted-foreground">
          Press Enter to connect. The token is sent only to the Local connector
          on your machine.
        </p>
      </div>
    </form>
  );
}
