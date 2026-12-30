import type {
  DeploymentPasswordReveal,
  DeploymentPasswordRevealResponse,
} from "@opencode-bazook/contracts";
import { Check, Copy, KeyRound } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { Button } from "#/components/ui/button.tsx";
import { Input } from "#/components/ui/input.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import { usePasswordReveal } from "../hooks/use-password-reveal.ts";
import {
  copyButtonLabel,
  copyMessage,
  PasswordRevealButtonLabel,
  PasswordRevealWarning,
  passwordRevealUnavailableCopy,
  type PasswordRevealState,
} from "../password-reveal.ts";

export interface DeploymentPasswordRevealSectionProps {
  readonly id: string;
  readonly reveal: DeploymentPasswordReveal;
  readonly onRevealPassword: (
    id: string,
  ) => Promise<DeploymentPasswordRevealResponse>;
}

export interface DeploymentPasswordRevealPanelProps {
  readonly state: PasswordRevealState;
  readonly onReveal: () => void;
  readonly onCopy: () => void;
  readonly onHide: () => void;
}

export function DeploymentPasswordRevealPanel({
  state,
  onReveal,
  onCopy,
  onHide,
}: DeploymentPasswordRevealPanelProps) {
  const unavailableCopy =
    state.kind === "unavailable"
      ? passwordRevealUnavailableCopy(state.reason)
      : undefined;
  return (
    <section aria-labelledby="deployment-password-title" className="space-y-3">
      <div>
        <h2 id="deployment-password-title" className="text-base font-medium">
          OpenCode password
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          One-time reveal for a newly generated OpenCode password.
        </p>
      </div>
      {state.kind === "offer" && (
        <div className="space-y-3">
          <Alert>
            <KeyRound className="size-4" aria-hidden="true" />
            <AlertTitle>Reveal at most once</AlertTitle>
            <AlertDescription>{PasswordRevealWarning}</AlertDescription>
          </Alert>
          <Button type="button" size="sm" onClick={onReveal}>
            <KeyRound className="size-3.5" aria-hidden="true" />
            {PasswordRevealButtonLabel}
          </Button>
        </div>
      )}
      {state.kind === "pending" && (
        <div className="space-y-2">
          <Button type="button" size="sm" disabled>
            <Spinner className="size-3" aria-hidden="true" />
            Revealing password
          </Button>
          <p className="text-xs text-muted-foreground">
            Requesting the password from the Local connector.
          </p>
        </div>
      )}
      {state.kind === "password" && (
        <div className="space-y-3">
          <Alert>
            <KeyRound className="size-4" aria-hidden="true" />
            <AlertTitle>Password revealed once</AlertTitle>
            <AlertDescription>{PasswordRevealWarning}</AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              readOnly
              aria-label="OpenCode password"
              value={state.password}
              className="min-w-0 flex-1 font-mono"
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button
              type="button"
              variant={state.copyOutcome === "copied" ? "secondary" : "outline"}
              size="sm"
              onClick={onCopy}
            >
              {state.copyOutcome === "copied" ? (
                <Check className="size-3.5" aria-hidden="true" />
              ) : (
                <Copy className="size-3.5" aria-hidden="true" />
              )}
              {copyButtonLabel(state.copyOutcome)}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onHide}>
              Hide password
            </Button>
          </div>
          <p
            aria-live="polite"
            className={
              state.copyOutcome === "failed"
                ? "text-xs text-destructive"
                : "text-xs text-muted-foreground"
            }
          >
            {copyMessage(state.copyOutcome)}
          </p>
        </div>
      )}
      {state.kind === "hidden" && (
        <Alert>
          <AlertTitle>Password hidden</AlertTitle>
          <AlertDescription>
            The password is no longer displayed and will not be offered again.
            Use the Secrets parameter, SSM Session Manager, or the Instance MOTD
            if you need it later.
          </AlertDescription>
        </Alert>
      )}
      {unavailableCopy !== undefined && (
        <Alert>
          <AlertTitle>{unavailableCopy.title}</AlertTitle>
          <AlertDescription className="space-y-1">
            <p>{unavailableCopy.message}</p>
            {unavailableCopy.guidance !== undefined && (
              <p>{unavailableCopy.guidance}</p>
            )}
          </AlertDescription>
        </Alert>
      )}
      {state.kind === "error" && (
        <Alert variant="destructive">
          <AlertTitle>Could not reveal password</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{state.message}</p>
            {state.canRetry && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onReveal}
              >
                <KeyRound className="size-3.5" aria-hidden="true" />
                {PasswordRevealButtonLabel}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}

export function DeploymentPasswordRevealSection({
  id,
  reveal,
  onRevealPassword,
}: DeploymentPasswordRevealSectionProps) {
  const { state, onReveal, onCopy, onHide } = usePasswordReveal({
    id,
    reveal,
    onRevealPassword,
  });

  return (
    <DeploymentPasswordRevealPanel
      state={state}
      onReveal={onReveal}
      onCopy={onCopy}
      onHide={onHide}
    />
  );
}
