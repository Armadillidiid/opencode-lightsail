import {
  CheckCircle2,
  CircleAlert,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Terminal,
  Unplug,
  WifiOff,
  X,
} from "lucide-react";
import { cn } from "cn";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import type {
  ConnectorHealthState,
  ConnectorState,
} from "#/lib/connector-state.ts";
import { defaultConnectorPort } from "./commands.ts";
import {
  connectorStatusGlyph,
  connectorStatusTone,
  presentConnectorHealth,
  presentConnectorStatus,
  retryAttemptLabel,
  retryIntervalLabel,
  type ConnectorActionKind,
  type HealthTone,
  type StatusGlyphKind,
  type StatusTone,
} from "./presentation.ts";
import { ConnectorRetryIntervalMs, shouldAutoRetry } from "./retry-policy.ts";

export interface StatusHeaderProps {
  readonly state: ConnectorState;
  readonly attempts: number;
  readonly visibleHealth: ConnectorHealthState;
  readonly healthPort: number | undefined;
  readonly onAction: (kind: ConnectorActionKind) => void;
  readonly onCheckHealth: () => void;
}

const toneClasses: Record<StatusTone, string> = {
  ok: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  busy: "border-border bg-muted text-foreground",
  error: "border-destructive/25 bg-destructive/10 text-destructive",
  neutral: "border-border bg-muted/60 text-foreground",
};

const healthDotClasses: Record<HealthTone, string> = {
  idle: "bg-muted-foreground/40",
  checking: "animate-pulse bg-muted-foreground",
  detected: "bg-emerald-500",
  missing: "bg-amber-500",
  error: "bg-destructive",
};

const actionIcons: Record<ConnectorActionKind, typeof RefreshCw> = {
  check: RefreshCw,
  retry: RefreshCw,
  disconnect: X,
};

function StatusGlyphIcon({ glyph }: { glyph: StatusGlyphKind }) {
  switch (glyph) {
    case "spinner":
      return <Spinner className="size-5" aria-label="Connecting" />;
    case "connected":
      return <CheckCircle2 className="size-5" aria-hidden="true" />;
    case "offline":
      return <WifiOff className="size-5" aria-hidden="true" />;
    case "token":
      return <KeyRound className="size-5" aria-hidden="true" />;
    case "forbidden":
      return <ShieldAlert className="size-5" aria-hidden="true" />;
    case "alert":
      return <CircleAlert className="size-5" aria-hidden="true" />;
    case "unplugged":
      return <Unplug className="size-5" aria-hidden="true" />;
    case "terminal":
      return <Terminal className="size-5" aria-hidden="true" />;
    default: {
      const unreachable: never = glyph;
      return unreachable;
    }
  }
}

function StatusGlyph({ state }: { state: ConnectorState }) {
  return (
    <div
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-xl border",
        toneClasses[connectorStatusTone(state)],
      )}
    >
      <StatusGlyphIcon glyph={connectorStatusGlyph(state)} />
    </div>
  );
}

function HealthGlyph({ tone }: { tone: HealthTone }) {
  if (tone === "checking") {
    return (
      <Spinner className="size-3.5" aria-label="Checking connector health" />
    );
  }
  return (
    <span
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-full",
        healthDotClasses[tone],
      )}
      aria-hidden="true"
    />
  );
}

export function StatusHeader({
  state,
  attempts,
  visibleHealth,
  healthPort,
  onAction,
  onCheckHealth,
}: StatusHeaderProps) {
  const presentation = presentConnectorStatus(state);
  const healthPresentation = presentConnectorHealth(
    visibleHealth,
    healthPort ?? defaultConnectorPort,
  );
  const busy = state.status === "initializing" || state.status === "connecting";

  return (
    <section
      className="rounded-2xl border bg-card/80 p-5 shadow-sm backdrop-blur-sm sm:p-6"
      aria-live="polite"
      aria-busy={busy}
    >
      <div className="flex items-start gap-4">
        <StatusGlyph state={state} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
              Local connector
            </span>
            <Badge variant={presentation.badgeVariant} className="gap-1.5">
              {presentation.badgeLabel}
            </Badge>
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
            {presentation.title}
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {presentation.description}
          </p>

          {presentation.details !== undefined && (
            <dl className="mt-3 flex flex-wrap gap-2 text-xs">
              <div className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1">
                <dt className="text-muted-foreground">
                  {presentation.details.label}
                </dt>
                <dd className="font-medium">
                  {presentation.details.descriptor.name}
                </dd>
              </div>
              <div className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1">
                <dt className="text-muted-foreground">Version</dt>
                <dd className="font-medium">
                  {presentation.details.descriptor.version}
                </dd>
              </div>
              <div className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1">
                <dt className="text-muted-foreground">Port</dt>
                <dd className="font-mono">{presentation.details.port}</dd>
              </div>
            </dl>
          )}

          {busy && (
            <div className="mt-4 flex items-center gap-2 text-sm">
              <Spinner className="size-4" aria-label="Connecting" />
              <span className="font-medium">
                {state.status === "connecting"
                  ? `Connecting to Local connector on localhost:${state.port}`
                  : "Preparing your connector session…"}
              </span>
            </div>
          )}

          {shouldAutoRetry(state) && (
            <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <Spinner className="size-4" aria-label="Retrying" />
              <span className="font-medium">{retryAttemptLabel(attempts)}</span>
              <span className="text-muted-foreground">
                · {retryIntervalLabel(ConnectorRetryIntervalMs)}
              </span>
            </div>
          )}

          {state.status === "disconnected" && (
            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border bg-muted/35 px-3 py-2">
              <HealthGlyph tone={healthPresentation.tone} />
              <div className="min-w-0 flex-1 text-sm">
                <span className="font-medium">{healthPresentation.label}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {healthPresentation.description}
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onCheckHealth}
                disabled={healthPort === undefined}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                Check now
              </Button>
            </div>
          )}

          {presentation.actions.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {presentation.actions.map((action) => {
                const Icon = actionIcons[action.kind];
                return (
                  <Button
                    key={action.kind}
                    type="button"
                    variant={action.variant}
                    size="sm"
                    onClick={() => {
                      onAction(action.kind);
                    }}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    {action.label}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
