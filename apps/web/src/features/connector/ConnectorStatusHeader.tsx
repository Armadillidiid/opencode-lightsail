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
import {
  ConnectorRetryIntervalMs,
  deriveConnectorLifecycle,
} from "@opencode-bazook/client-runtime/connector/lifecycle";
import type {
  ConnectorHealthState,
  ConnectorState,
} from "@opencode-bazook/client-runtime/connector/session-state";
import { defaultConnectorPort } from "./commands.ts";
import {
  presentConnectorHealth,
  presentConnectorStatus,
  retryAttemptLabel,
  retryIntervalLabel,
  type ConnectorActionKind,
  type HealthTone,
  type StatusGlyphKind,
  type StatusTone,
} from "./presentation.ts";

const toneClasses: Record<StatusTone, string> = {
  ok: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  busy: "border-border bg-muted text-foreground",
  error: "border-destructive/25 bg-destructive/10 text-destructive",
  neutral: "border-border bg-muted/60 text-foreground",
};

const glyphIcons: Record<
  Exclude<StatusGlyphKind, "spinner">,
  typeof Terminal
> = {
  check: CheckCircle2,
  offline: WifiOff,
  key: KeyRound,
  "shield-alert": ShieldAlert,
  alert: CircleAlert,
  unplug: Unplug,
  terminal: Terminal,
};

function StatusGlyph({
  tone,
  glyph,
}: {
  readonly tone: StatusTone;
  readonly glyph: StatusGlyphKind;
}) {
  const Icon = glyph === "spinner" ? null : glyphIcons[glyph];
  return (
    <div
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-xl border",
        toneClasses[tone],
      )}
    >
      {Icon === null ? (
        <Spinner className="size-5" aria-label="Connecting" />
      ) : (
        <Icon className="size-5" aria-hidden="true" />
      )}
    </div>
  );
}

const healthDotClasses: Record<HealthTone, string> = {
  idle: "bg-muted-foreground/40",
  checking: "animate-pulse bg-muted-foreground",
  detected: "bg-emerald-500",
  missing: "bg-amber-500",
  error: "bg-destructive",
};

function HealthGlyph({ health }: { health: ConnectorHealthState }) {
  if (health.status === "checking") {
    return (
      <Spinner className="size-3.5" aria-label="Checking connector health" />
    );
  }
  const tone =
    health.status === "detected"
      ? "detected"
      : health.status === "unreachable"
        ? "missing"
        : health.status === "idle"
          ? "idle"
          : "error";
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

const actionIcons: Record<ConnectorActionKind, typeof RefreshCw> = {
  check: RefreshCw,
  retry: RefreshCw,
  disconnect: X,
};

export interface ConnectorStatusHeaderProps {
  readonly state: ConnectorState;
  readonly attempts: number;
  readonly healthState: ConnectorHealthState;
  readonly healthPort: number | undefined;
  readonly busy: boolean;
  readonly onCheckHealth: () => void;
  readonly actionHandlers: Record<ConnectorActionKind, () => void>;
}

export function ConnectorStatusHeader({
  state,
  attempts,
  healthState,
  healthPort,
  busy,
  onCheckHealth,
  actionHandlers,
}: ConnectorStatusHeaderProps) {
  const presentation = presentConnectorStatus(state);
  const lifecycle = deriveConnectorLifecycle(state, { healthPort });
  const visibleHealth = lifecycle.health.visibleState(healthState);
  const healthPresentation = presentConnectorHealth(
    visibleHealth,
    healthPort ?? defaultConnectorPort,
  );

  return (
    <section
      className="rounded-2xl border bg-card/80 p-5 shadow-sm backdrop-blur-sm sm:p-6"
      aria-live="polite"
      aria-busy={busy}
    >
      <div className="flex items-start gap-4">
        <StatusGlyph tone={presentation.tone} glyph={presentation.glyph} />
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

          {lifecycle.retry.active && (
            <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <Spinner className="size-4" aria-label="Retrying" />
              <span className="font-medium">{retryAttemptLabel(attempts)}</span>
              <span className="text-muted-foreground">
                · {retryIntervalLabel(ConnectorRetryIntervalMs)}
              </span>
            </div>
          )}

          {lifecycle.health.probes && (
            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border bg-muted/35 px-3 py-2">
              <HealthGlyph health={visibleHealth} />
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
                    onClick={actionHandlers[action.kind]}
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
