import type { SubmitEvent } from "react";
import { Eye, EyeOff, KeyRound } from "lucide-react";
import { Button } from "#/components/ui/button.tsx";
import { Input } from "#/components/ui/input.tsx";
import { Label } from "#/components/ui/label.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import { defaultConnectorPort } from "./commands.ts";

export interface ManualTokenFormProps {
  readonly tokenInput: string;
  readonly onTokenChange: (value: string) => void;
  readonly showToken: boolean;
  readonly onToggleShowToken: () => void;
  readonly tokenError: string | undefined;
  readonly portInput: string;
  readonly onPortChange: (value: string) => void;
  readonly portError: string | undefined;
  readonly busy: boolean;
  readonly onSubmit: (event: SubmitEvent<HTMLFormElement>) => void;
}

export function ManualTokenForm({
  tokenInput,
  onTokenChange,
  showToken,
  onToggleShowToken,
  tokenError,
  portInput,
  onPortChange,
  portError,
  busy,
  onSubmit,
}: ManualTokenFormProps) {
  return (
    <form
      onSubmit={onSubmit}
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
              onTokenChange(event.target.value);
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
            onClick={onToggleShowToken}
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
            onPortChange(event.target.value);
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
