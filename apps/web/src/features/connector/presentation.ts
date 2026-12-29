import { connectorBaseUrl } from "@opencode-bazook/client-runtime";
import type { ConnectorDescriptor } from "@opencode-bazook/contracts";
import {
  deriveConnectorLifecycle,
  type ConnectorActionKind,
} from "#/lib/connector-lifecycle.ts";
import type {
  ConnectorHealthState,
  ConnectorState,
  DisconnectedNotice,
} from "#/lib/connector-state.ts";

type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

export type { ConnectorActionKind };

export interface ConnectorActionPresentation {
  readonly kind: ConnectorActionKind;
  readonly label: string;
  readonly variant: "default" | "outline";
}

type ConnectorActionSpec = Omit<ConnectorActionPresentation, "kind">;

const actionSpecs: Record<
  ConnectorState["status"],
  Partial<Record<ConnectorActionKind, ConnectorActionSpec>>
> = {
  initializing: {},
  connecting: {},
  connected: {
    check: { label: "Check connection", variant: "outline" },
    disconnect: { label: "Disconnect", variant: "outline" },
  },
  unreachable: {
    retry: { label: "Retry now", variant: "default" },
    disconnect: { label: "Disconnect", variant: "outline" },
  },
  "invalid-token": {
    disconnect: { label: "Clear", variant: "outline" },
  },
  forbidden: {
    retry: { label: "Retry now", variant: "default" },
    disconnect: { label: "Disconnect", variant: "outline" },
  },
  "protocol-error": {
    retry: { label: "Retry now", variant: "default" },
    disconnect: { label: "Disconnect", variant: "outline" },
  },
  "connection-lost": {
    retry: { label: "Retry now", variant: "default" },
    disconnect: { label: "Disconnect", variant: "outline" },
  },
  disconnected: {},
};

const presentationActions = (
  state: ConnectorState,
): readonly ConnectorActionPresentation[] => {
  const specs = actionSpecs[state.status];
  return deriveConnectorLifecycle(state).actions.map((kind) => {
    const spec = specs[kind];
    if (spec === undefined) {
      throw new Error(
        `No connector action presentation for ${state.status}/${kind}`,
      );
    }
    return { kind, ...spec };
  });
};

export interface ConnectorDetailsPresentation {
  readonly label: string;
  readonly descriptor: ConnectorDescriptor;
  readonly port: number;
}

export type StatusTone = "ok" | "busy" | "error" | "neutral";

export type StatusGlyphKind =
  | "spinner"
  | "check"
  | "offline"
  | "key"
  | "shield-alert"
  | "alert"
  | "unplug"
  | "terminal";

export interface StatusPresentation {
  readonly badgeLabel: string;
  readonly badgeVariant: BadgeVariant;
  readonly tone: StatusTone;
  readonly glyph: StatusGlyphKind;
  readonly title: string;
  readonly description: string;
  readonly details?: ConnectorDetailsPresentation;
  readonly actions: readonly ConnectorActionPresentation[];
}

export const retryAttemptLabel = (attempts: number): string =>
  `Still trying, attempt ${Math.max(1, attempts)}`;

const disconnectedNotices: Record<
  DisconnectedNotice,
  { readonly title: string; readonly description: string }
> = {
  "malformed-fragment": {
    title: "That connect link is malformed",
    description:
      "Run the Local connector again and open the fresh link it prints, or paste its token manually below.",
  },
  "invalid-token-fragment": {
    title: "That connect link has an invalid token",
    description:
      "Run the Local connector again and open the fresh link it prints, or paste the new token below.",
  },
  "invalid-port-fragment": {
    title: "That connect link has an invalid port",
    description:
      "Run the Local connector again and open the fresh link it prints, or enter the connector's port below.",
  },
};

const defaultDisconnectedTitle = "Connect to your Local connector";
const defaultDisconnectedDescription =
  "Run the Local connector on your machine, then paste its token below or open the connect link it prints. The token stays in this tab.";

type StateForStatus<Status extends ConnectorState["status"]> = Extract<
  ConnectorState,
  { readonly status: Status }
>;

type StatusRenderer<Status extends ConnectorState["status"]> = (
  state: StateForStatus<Status>,
) => StatusPresentation;

type StatusPresentationTable = {
  readonly [Status in ConnectorState["status"]]: (
    state: ConnectorState,
  ) => StatusPresentation;
};

function assertConnectorStatus<Status extends ConnectorState["status"]>(
  state: ConnectorState,
  status: Status,
): asserts state is StateForStatus<Status> {
  if (state.status !== status) {
    throw new Error(`Expected connector status ${status}`);
  }
}

/**
 * Binds a status key to its narrowed renderer while keeping the exhaustive
 * table callable through indexed dispatch.
 */
const statusRenderer =
  <Status extends ConnectorState["status"]>(
    status: Status,
    render: StatusRenderer<Status>,
  ): ((state: ConnectorState) => StatusPresentation) =>
  (state) => {
    assertConnectorStatus(state, status);
    return render(state);
  };

const statusPresentations = {
  initializing: statusRenderer("initializing", (state) => ({
    badgeLabel: "Starting",
    badgeVariant: "secondary",
    tone: "busy",
    glyph: "spinner",
    title: "Preparing your connector session",
    description:
      "Reading the connect link or this tab's saved session. The URL fragment is removed before any request is sent.",
    actions: presentationActions(state),
  })),
  connecting: statusRenderer("connecting", (state) => ({
    badgeLabel: "Connecting",
    badgeVariant: "secondary",
    tone: "busy",
    glyph: "spinner",
    title: state.previous
      ? "Reconnecting to the Local connector"
      : "Connecting to the Local connector",
    description: `Checking the token with the Local connector on localhost:${state.port}.`,
    actions: presentationActions(state),
  })),
  connected: statusRenderer("connected", (state) => ({
    badgeLabel: "Connected",
    badgeVariant: "default",
    tone: "ok",
    glyph: "check",
    title: "Connected to the Local connector",
    description:
      "The Local connector accepted this tab's token. The application is ready.",
    details: {
      label: "Connector",
      descriptor: state.descriptor,
      port: state.port,
    },
    actions: presentationActions(state),
  })),
  unreachable: statusRenderer("unreachable", (state) => {
    const timedOut = state.reason === "timeout";
    return {
      badgeLabel: timedOut ? "Timed out" : "Not detected",
      badgeVariant: "destructive",
      tone: "error",
      glyph: "offline",
      title: timedOut
        ? "Local connector timed out"
        : "Local connector not running",
      description: `Nothing answered at ${connectorBaseUrl(state.port)}. Start the Local connector using the command on this page; this screen retries on its own.`,
      actions: presentationActions(state),
    };
  }),
  "invalid-token": statusRenderer("invalid-token", (state) => ({
    badgeLabel: "Invalid token",
    badgeVariant: "destructive",
    tone: "error",
    glyph: "key",
    title: "The connector rejected that token",
    description:
      "The Local connector answered with HTTP 401. It may have restarted with a fresh token. Run the connector again and open its new connect link or paste the new token below.",
    actions: presentationActions(state),
  })),
  forbidden: statusRenderer("forbidden", (state) => ({
    badgeLabel: "Origin blocked",
    badgeVariant: "destructive",
    tone: "error",
    glyph: "shield-alert",
    title: "This web origin isn't allowed",
    description:
      "The Local connector refused requests from this page's origin (HTTP 403). Open the app from an allowed origin, then try again.",
    actions: presentationActions(state),
  })),
  "protocol-error": statusRenderer("protocol-error", (state) => ({
    badgeLabel: "Unexpected response",
    badgeVariant: "destructive",
    tone: "error",
    glyph: "alert",
    title: "Unexpected response from the connector",
    description:
      "Something answered on this port, but the response didn't match the connector contract. Check that the connector and web app versions match, then retry.",
    actions: presentationActions(state),
  })),
  "connection-lost": statusRenderer("connection-lost", (state) => ({
    badgeLabel: "Connection lost",
    badgeVariant: "destructive",
    tone: "error",
    glyph: "unplug",
    title: "Lost connection to the Local connector",
    description: `The Local connector on localhost:${state.port} stopped responding. Start it again and this screen reconnects automatically.`,
    details: {
      label: "Last known connector",
      descriptor: state.descriptor,
      port: state.port,
    },
    actions: presentationActions(state),
  })),
  disconnected: statusRenderer("disconnected", (state) => {
    const notice = state.notice;
    if (notice === undefined) {
      return {
        badgeLabel: "Not connected",
        badgeVariant: "outline",
        tone: "neutral",
        glyph: "terminal",
        title: defaultDisconnectedTitle,
        description: defaultDisconnectedDescription,
        actions: presentationActions(state),
      };
    }
    const content = disconnectedNotices[notice];
    return {
      badgeLabel: "Link problem",
      badgeVariant: "destructive",
      tone: "error",
      glyph: "alert",
      title: content.title,
      description: content.description,
      actions: presentationActions(state),
    };
  }),
} satisfies StatusPresentationTable;

export const connectorStatusTone = (state: ConnectorState): StatusTone =>
  statusPresentations[state.status](state).tone;

export const connectorStatusGlyph = (state: ConnectorState): StatusGlyphKind =>
  statusPresentations[state.status](state).glyph;

export const retryIntervalLabel = (intervalMs: number): string => {
  const seconds = intervalMs / 1000;
  if (Number.isInteger(seconds)) {
    return `retrying every ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  }
  return `retrying every ${intervalMs} ms`;
};

export const presentConnectorStatus = (
  state: ConnectorState,
): StatusPresentation => statusPresentations[state.status](state);

export type HealthTone = "idle" | "checking" | "detected" | "missing" | "error";

export interface ConnectorHealthPresentation {
  readonly tone: HealthTone;
  readonly label: string;
  readonly description: string;
}

export const presentConnectorHealth = (
  health: ConnectorHealthState,
  fallbackPort: number,
): ConnectorHealthPresentation => {
  switch (health.status) {
    case "idle":
      return {
        tone: "idle",
        label: "Waiting to check",
        description: `Will look for a Local connector on localhost:${fallbackPort}.`,
      };
    case "checking":
      return {
        tone: "checking",
        label: "Checking for Local connector",
        description: `Looking for a Local connector on localhost:${health.port}.`,
      };
    case "detected":
      return {
        tone: "detected",
        label: "Local connector detected",
        description: `A Local connector is responding on localhost:${health.port}. Paste its token to connect.`,
      };
    case "unreachable":
      return {
        tone: "missing",
        label: "No Local connector detected",
        description:
          health.reason === "timeout"
            ? `localhost:${health.port} did not respond. Start the connector with the command on this page.`
            : `Nothing is listening on localhost:${health.port}. Start the connector with the command on this page.`,
      };
    case "protocol-error":
      return {
        tone: "error",
        label: "Unexpected service on this port",
        description: `Something responded on localhost:${health.port}, but it isn't a compatible Local connector.`,
      };
    case "invalid-port":
      return {
        tone: "error",
        label: "Invalid port",
        description:
          "Enter a port between 1 and 65535 to check for a Local connector.",
      };
    default: {
      const unreachable: never = health;
      return unreachable;
    }
  }
};
