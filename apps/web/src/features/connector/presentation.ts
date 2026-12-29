import { connectorBaseUrl } from "@opencode-bazook/client-runtime";
import type { ConnectorDescriptor } from "@opencode-bazook/contracts";
import type {
  ConnectorHealthState,
  ConnectorState,
  DisconnectedNotice,
} from "#/lib/connector-state.ts";

type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

export type ConnectorActionKind = "check" | "retry" | "disconnect";

export interface ConnectorActionPresentation {
  readonly kind: ConnectorActionKind;
  readonly label: string;
  readonly variant: "default" | "outline";
}

export interface ConnectorDetailsPresentation {
  readonly label: string;
  readonly descriptor: ConnectorDescriptor;
  readonly port: number;
}

export interface StatusPresentation {
  readonly badgeLabel: string;
  readonly badgeVariant: BadgeVariant;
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

type StatusPresentationTable = {
  readonly [Status in ConnectorState["status"]]: (
    state: StateForStatus<Status>,
  ) => StatusPresentation;
};

const statusPresentations = {
  initializing: () => ({
    badgeLabel: "Starting",
    badgeVariant: "secondary",
    title: "Preparing your connector session",
    description:
      "Reading the connect link or this tab's saved session. The URL fragment is removed before any request is sent.",
    actions: [],
  }),
  connecting: (state) => ({
    badgeLabel: "Connecting",
    badgeVariant: "secondary",
    title: state.previous
      ? "Reconnecting to the Local connector"
      : "Connecting to the Local connector",
    description: `Checking the token with the Local connector on localhost:${state.port}.`,
    actions: [],
  }),
  connected: (state) => ({
    badgeLabel: "Connected",
    badgeVariant: "default",
    title: "Connected to the Local connector",
    description:
      "The Local connector accepted this tab's token. The workspace is ready.",
    details: {
      label: "Connector",
      descriptor: state.descriptor,
      port: state.port,
    },
    actions: [
      { kind: "check", label: "Check connection", variant: "outline" },
      { kind: "disconnect", label: "Disconnect", variant: "outline" },
    ],
  }),
  unreachable: (state) => {
    const timedOut = state.reason === "timeout";
    return {
      badgeLabel: timedOut ? "Timed out" : "Not detected",
      badgeVariant: "destructive",
      title: timedOut
        ? "Local connector timed out"
        : "Local connector not running",
      description: `Nothing answered at ${connectorBaseUrl(state.port)}. Start the Local connector using the command on this page; this screen retries on its own.`,
      actions: [
        { kind: "retry", label: "Retry now", variant: "default" },
        { kind: "disconnect", label: "Disconnect", variant: "outline" },
      ],
    };
  },
  "invalid-token": () => ({
    badgeLabel: "Invalid token",
    badgeVariant: "destructive",
    title: "The connector rejected that token",
    description:
      "The Local connector answered with HTTP 401. It may have restarted with a fresh token. Run the connector again and open its new connect link or paste the new token below.",
    actions: [{ kind: "disconnect", label: "Clear", variant: "outline" }],
  }),
  forbidden: () => ({
    badgeLabel: "Origin blocked",
    badgeVariant: "destructive",
    title: "This web origin isn't allowed",
    description:
      "The Local connector refused requests from this page's origin (HTTP 403). Open the app from an allowed origin, then try again.",
    actions: [
      { kind: "retry", label: "Retry now", variant: "default" },
      { kind: "disconnect", label: "Disconnect", variant: "outline" },
    ],
  }),
  "protocol-error": () => ({
    badgeLabel: "Unexpected response",
    badgeVariant: "destructive",
    title: "Unexpected response from the connector",
    description:
      "Something answered on this port, but the response didn't match the connector contract. Check that the connector and web app versions match, then retry.",
    actions: [
      { kind: "retry", label: "Retry now", variant: "default" },
      { kind: "disconnect", label: "Disconnect", variant: "outline" },
    ],
  }),
  "connection-lost": (state) => ({
    badgeLabel: "Connection lost",
    badgeVariant: "destructive",
    title: "Lost connection to the Local connector",
    description: `The Local connector on localhost:${state.port} stopped responding. Start it again and this screen reconnects automatically.`,
    details: {
      label: "Last known connector",
      descriptor: state.descriptor,
      port: state.port,
    },
    actions: [
      { kind: "retry", label: "Retry now", variant: "default" },
      { kind: "disconnect", label: "Disconnect", variant: "outline" },
    ],
  }),
  disconnected: (state) => {
    const notice = state.notice;
    if (notice === undefined) {
      return {
        badgeLabel: "Not connected",
        badgeVariant: "outline",
        title: defaultDisconnectedTitle,
        description: defaultDisconnectedDescription,
        actions: [],
      };
    }
    const content = disconnectedNotices[notice];
    return {
      badgeLabel: "Link problem",
      badgeVariant: "destructive",
      title: content.title,
      description: content.description,
      actions: [],
    };
  },
} satisfies StatusPresentationTable;

export type StatusTone = "ok" | "busy" | "error" | "neutral";

export type StatusGlyphKind =
  | "spinner"
  | "connected"
  | "offline"
  | "token"
  | "forbidden"
  | "alert"
  | "unplugged"
  | "terminal";

export const connectorStatusTone = (state: ConnectorState): StatusTone => {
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

export const connectorStatusGlyph = (
  state: ConnectorState,
): StatusGlyphKind => {
  switch (state.status) {
    case "initializing":
    case "connecting":
      return "spinner";
    case "connected":
      return "connected";
    case "unreachable":
      return "offline";
    case "invalid-token":
      return "token";
    case "forbidden":
      return "forbidden";
    case "protocol-error":
      return "alert";
    case "connection-lost":
      return "unplugged";
    case "disconnected":
      return state.notice === undefined ? "terminal" : "alert";
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
};

export const retryIntervalLabel = (intervalMs: number): string => {
  const seconds = intervalMs / 1000;
  if (Number.isInteger(seconds)) {
    return `retrying every ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  }
  return `retrying every ${intervalMs} ms`;
};

export const presentConnectorStatus = (
  state: ConnectorState,
): StatusPresentation => {
  switch (state.status) {
    case "initializing":
      return statusPresentations.initializing();
    case "connecting":
      return statusPresentations.connecting(state);
    case "connected":
      return statusPresentations.connected(state);
    case "unreachable":
      return statusPresentations.unreachable(state);
    case "invalid-token":
      return statusPresentations["invalid-token"]();
    case "forbidden":
      return statusPresentations.forbidden();
    case "protocol-error":
      return statusPresentations["protocol-error"]();
    case "connection-lost":
      return statusPresentations["connection-lost"](state);
    case "disconnected":
      return statusPresentations.disconnected(state);
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
};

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
