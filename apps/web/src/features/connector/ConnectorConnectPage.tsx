import { useEffect, useMemo, useRef, useState } from "react";
import type { SubmitEvent } from "react";
import {
  Check,
  CheckCircle2,
  CircleAlert,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  Monitor,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Unplug,
  WifiOff,
  X,
} from "lucide-react";
import { ConnectorOrigin } from "@opencode-bazook/client-runtime";
import { cn } from "cn";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card.tsx";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import { Input } from "#/components/ui/input.tsx";
import { Label } from "#/components/ui/label.tsx";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select.tsx";
import { Separator } from "#/components/ui/separator.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import type {
  ConnectorState,
  ConnectorHealthState,
} from "#/lib/connector-state.ts";
import { copyTextToClipboard, type CopyOutcome } from "./clipboard.ts";
import {
  buildConnectorCommand,
  defaultConnectorPort,
  defaultPackageManager,
  isPackageManagerId,
  packageManagerOptions,
  parseConnectorPortInput,
  type PackageManagerId,
} from "./commands.ts";
import {
  presentConnectorHealth,
  presentConnectorStatus,
  retryAttemptLabel,
  type ConnectorActionKind,
  type HealthTone,
} from "./presentation.ts";
import {
  connectorStatePort,
  shouldAutoRetry,
  visibleHealthState,
} from "#/lib/connector-policy.ts";
import { useConnector } from "./use-connector.ts";

const packageManagerItems = packageManagerOptions.map((option) => ({
  value: option.id,
  label: option.label,
}));

const copyFeedback: Record<CopyOutcome, string> = {
  copied: "Command copied to clipboard.",
  failed:
    "Couldn't copy automatically. Select the command and copy it manually.",
};

type StatusTone = "ok" | "busy" | "error" | "neutral";

const statusTone = (state: ConnectorState): StatusTone => {
  switch (state.status) {
    case "connected":
      return "ok";
    case "initializing":
    case "connecting":
      return "busy";
    case "unreachable":
    case "invalid-token":
    case "forbidden":
    case "protocol-error":
    case "connection-lost":
      return "error";
    case "disconnected":
      return state.notice === undefined ? "neutral" : "error";
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
};

const toneClasses: Record<StatusTone, string> = {
  ok: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  busy: "border-border bg-muted text-foreground",
  error: "border-destructive/25 bg-destructive/10 text-destructive",
  neutral: "border-border bg-muted/60 text-foreground",
};

function StatusGlyph({ state }: { state: ConnectorState }) {
  const tone = statusTone(state);
  let icon;
  switch (state.status) {
    case "initializing":
    case "connecting":
      icon = <Spinner className="size-5" aria-label="Connecting" />;
      break;
    case "connected":
      icon = <CheckCircle2 className="size-5" aria-hidden="true" />;
      break;
    case "unreachable":
      icon = <WifiOff className="size-5" aria-hidden="true" />;
      break;
    case "invalid-token":
      icon = <KeyRound className="size-5" aria-hidden="true" />;
      break;
    case "forbidden":
      icon = <ShieldAlert className="size-5" aria-hidden="true" />;
      break;
    case "protocol-error":
      icon = <CircleAlert className="size-5" aria-hidden="true" />;
      break;
    case "connection-lost":
      icon = <Unplug className="size-5" aria-hidden="true" />;
      break;
    case "disconnected":
      icon =
        state.notice === undefined ? (
          <Terminal className="size-5" aria-hidden="true" />
        ) : (
          <CircleAlert className="size-5" aria-hidden="true" />
        );
      break;
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
  return (
    <div
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-xl border",
        toneClasses[tone],
      )}
    >
      {icon}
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

export function ConnectorConnectPage() {
  const [packageManager, setPackageManager] = useState<PackageManagerId>(
    defaultPackageManager,
  );
  const [portInput, setPortInput] = useState(String(defaultConnectorPort));
  const [localPortError, setLocalPortError] = useState<string | undefined>();
  const [tokenInput, setTokenInput] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [syncedActivePort, setSyncedActivePort] = useState<
    number | undefined
  >();
  const [copyNotice, setCopyNotice] = useState<{
    readonly command: string;
    readonly outcome: CopyOutcome;
  } | null>(null);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const parsedPort = useMemo(
    () => parseConnectorPortInput(portInput),
    [portInput],
  );
  const healthPort = parsedPort.ok ? parsedPort.port : undefined;
  const connector = useConnector();
  const { state, authError, setHealthPort } = connector;

  useEffect(() => {
    setHealthPort(healthPort);
  }, [healthPort, setHealthPort]);

  useEffect(
    () => () => {
      setHealthPort(undefined);
    },
    [setHealthPort],
  );

  const presentation = presentConnectorStatus(state);
  const command = buildConnectorCommand(
    packageManager,
    parsedPort.ok ? parsedPort.port : defaultConnectorPort,
  );
  const visibleHealth = visibleHealthState(connector.healthState, healthPort);
  const healthPresentation = presentConnectorHealth(
    visibleHealth,
    healthPort ?? defaultConnectorPort,
  );

  const copyOutcome =
    copyNotice !== null && copyNotice.command === command
      ? copyNotice.outcome
      : undefined;

  const activePort = connectorStatePort(state);
  if (activePort !== undefined && activePort !== syncedActivePort) {
    setSyncedActivePort(activePort);
    setPortInput(String(activePort));
    setLocalPortError(undefined);
  }

  useEffect(
    () => () => {
      if (copyResetTimer.current !== null) {
        clearTimeout(copyResetTimer.current);
      }
    },
    [],
  );

  const busy = state.status === "initializing" || state.status === "connecting";
  const tokenError =
    authError?.field === "token" ? authError.message : undefined;
  const portError =
    localPortError ??
    (authError?.field === "port" ? authError.message : undefined);

  const handleCopy = async () => {
    const outcome = await copyTextToClipboard(command);
    setCopyNotice({ command, outcome });
    if (copyResetTimer.current !== null) {
      clearTimeout(copyResetTimer.current);
    }
    copyResetTimer.current = setTimeout(() => {
      setCopyNotice(null);
    }, 2400);
  };

  const handleTokenChange = (value: string) => {
    setTokenInput(value);
    if (authError?.field === "token") {
      connector.clearAuthError();
    }
  };

  const handlePortChange = (value: string) => {
    setPortInput(value);
    setLocalPortError(undefined);
    if (authError?.field === "port") {
      connector.clearAuthError();
    }
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = parseConnectorPortInput(portInput);
    if (!parsed.ok) {
      setLocalPortError(parsed.message);
      return;
    }
    setLocalPortError(undefined);
    connector.authenticate(tokenInput.trim(), parsed.port);
  };

  const handleDisconnect = () => {
    setTokenInput("");
    setShowToken(false);
    setLocalPortError(undefined);
    connector.clearAuthError();
    connector.disconnect();
  };

  const actionHandlers: Record<ConnectorActionKind, () => void> = {
    check: connector.check,
    retry: connector.retry,
    disconnect: handleDisconnect,
  };

  const copyLabel =
    copyOutcome === "copied"
      ? "Copied"
      : copyOutcome === "failed"
        ? "Retry copy"
        : "Copy";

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
                  <span className="font-medium">
                    {retryAttemptLabel(connector.attempts)}
                  </span>
                  <span className="text-muted-foreground">
                    · retrying every 2 seconds
                  </span>
                </div>
              )}

              {state.status === "disconnected" && (
                <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border bg-muted/35 px-3 py-2">
                  <HealthGlyph health={visibleHealth} />
                  <div className="min-w-0 flex-1 text-sm">
                    <span className="font-medium">
                      {healthPresentation.label}
                    </span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {healthPresentation.description}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={connector.check}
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
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label
                    htmlFor="connector-package-manager"
                    className="text-xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    Package manager
                  </Label>
                  <Select
                    value={packageManager}
                    onValueChange={(value) => {
                      if (isPackageManagerId(value)) {
                        setPackageManager(value);
                      }
                    }}
                    items={packageManagerItems}
                  >
                    <SelectTrigger
                      id="connector-package-manager"
                      className="h-8 w-28 bg-background"
                      aria-label="Package manager"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {packageManagerOptions.map((option) => (
                          <SelectItem key={option.id} value={option.id}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-start gap-2 rounded-xl border bg-muted/45 p-2 sm:items-center">
                  <span
                    className="hidden select-none pl-1.5 font-mono text-sm text-muted-foreground sm:inline"
                    aria-hidden="true"
                  >
                    $
                  </span>
                  <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap px-1.5 py-1.5 font-mono text-[13px] leading-5 text-foreground">
                    {command}
                  </code>
                  <Button
                    type="button"
                    variant={copyOutcome === "copied" ? "secondary" : "outline"}
                    size="sm"
                    className="shrink-0"
                    onClick={() => {
                      void handleCopy();
                    }}
                  >
                    {copyOutcome === "copied" ? (
                      <Check className="size-3.5" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{copyLabel}</span>
                  </Button>
                </div>
                <p
                  aria-live="polite"
                  className={cn(
                    "min-h-4 text-xs",
                    copyOutcome === "failed"
                      ? "text-destructive"
                      : "text-muted-foreground",
                  )}
                >
                  {copyOutcome === undefined
                    ? `Pass --port <n> to listen somewhere other than ${defaultConnectorPort}.`
                    : copyFeedback[copyOutcome]}
                </p>
              </div>

              <Separator />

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
                    <h2 className="text-base font-medium">
                      Connect with a token
                    </h2>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    The connector prints a token and a connect link when it
                    starts. Paste the token here if you didn&apos;t open the
                    link.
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
                        tokenError === undefined
                          ? undefined
                          : "connector-token-error"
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
                      portError === undefined
                        ? undefined
                        : "connector-port-error"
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
                    Press Enter to connect. The token is sent only to the Local
                    connector on your machine.
                  </p>
                </div>
              </form>
            </CardContent>
          </Card>

          <div className="flex flex-col gap-5">
            <Card size="sm" className="bg-card/80">
              <CardHeader>
                <div className="flex items-center gap-2">
                  <span className="flex size-7 items-center justify-center rounded-md bg-muted">
                    <Monitor className="size-3.5" aria-hidden="true" />
                  </span>
                  <CardTitle>Browser check</CardTitle>
                </div>
                <CardDescription>
                  This page calls the loopback HTTP connector directly from your
                  browser.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2.5 text-sm">
                <div className="flex gap-2.5">
                  <Check
                    className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                  <p>
                    <span className="font-medium">Chrome and Edge</span> can
                    call the loopback HTTP connector from an HTTPS page.
                  </p>
                </div>
                <div className="flex gap-2.5">
                  <CircleAlert
                    className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
                    aria-hidden="true"
                  />
                  <p>
                    <span className="font-medium">Safari and Brave</span> may
                    block loopback HTTP requests. Disable shields in Brave or
                    switch to Chrome/Edge.
                  </p>
                </div>
                <div className="flex gap-2.5">
                  <ShieldAlert
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <p>
                    A TLS connector fallback isn&apos;t available yet, so the
                    connector must be reached over{" "}
                    <span className="font-mono text-xs">{ConnectorOrigin}</span>
                    .
                  </p>
                </div>
              </CardContent>
            </Card>

            <Card size="sm" className="bg-card/80">
              <CardHeader>
                <div className="flex items-center gap-2">
                  <span className="flex size-7 items-center justify-center rounded-md bg-muted">
                    <Terminal className="size-3.5" aria-hidden="true" />
                  </span>
                  <CardTitle>How the handoff works</CardTitle>
                </div>
              </CardHeader>
              <CardContent>
                <ol className="list-decimal space-y-2 pl-4 text-sm text-muted-foreground marker:text-muted-foreground/70">
                  <li>
                    Keep the connector terminal open while you use this tab.
                  </li>
                  <li>
                    Open the connect link it prints, or paste the token in the
                    form.
                  </li>
                  <li>
                    The token is validated with the protected describe endpoint
                    before a Connector session is saved.
                  </li>
                </ol>
              </CardContent>
            </Card>

            <div className="flex gap-3 rounded-xl border bg-muted/30 p-4">
              <LockKeyhole
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="text-sm font-medium">Token handling</p>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  The token stays in memory and this tab&apos;s sessionStorage
                  only. It is never written to localStorage or cookies and never
                  sent to the hosted frontend server. Connect links are stripped
                  from the address bar before validation.
                </p>
              </div>
            </div>
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-xs text-muted-foreground">
          <span>Loopback only · no cloud relay</span>
          <span>OpenCode Bazook</span>
        </footer>
      </main>
    </div>
  );
}
