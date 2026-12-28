import { connectorBaseUrl } from "@opencode-bazook/client-runtime";
import type { ConnectorDescriptor } from "@opencode-bazook/contracts";
import type {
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

const disconnectedDescriptions: Record<DisconnectedNotice, string> = {
  "malformed-fragment":
    "This connect link is malformed. Run the Local connector again and open the new link it prints.",
  "invalid-token-fragment":
    "This connect link has an invalid token format. Run the Local connector again and open the new link it prints.",
  "invalid-port-fragment":
    "This connect link has an invalid port. Run the Local connector again and open the new link it prints.",
};

const defaultDisconnectedDescription =
  "Run the Local connector in a terminal and open the connect link it prints. The token arrives in the URL fragment and is removed before any network request.";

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
    title: "Preparing connector request",
    description:
      "Reading the connect link or this tab's saved session. No request is sent until the URL fragment is removed.",
    actions: [],
  }),
  connecting: (state) => ({
    badgeLabel: "Connecting",
    badgeVariant: "secondary",
    title: state.previous
      ? "Checking the Local connector connection"
      : "Connecting to the Local connector",
    description: `Calling the protected describe endpoint on port ${state.port}.`,
    actions: [],
  }),
  connected: (state) => ({
    badgeLabel: "Connected",
    badgeVariant: "default",
    title: "Connected to the Local connector",
    description:
      "The bearer token was accepted by the protected describe endpoint.",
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
      badgeLabel: timedOut ? "Timed out" : "Not running",
      badgeVariant: "destructive",
      title: timedOut ? "Connector timed out" : "Connector not running",
      description: `Could not reach the Local connector at ${connectorBaseUrl(state.port)}. Start the Local connector in a terminal, then retry.`,
      actions: [
        { kind: "retry", label: "Retry", variant: "default" },
        { kind: "disconnect", label: "Disconnect", variant: "outline" },
      ],
    };
  },
  "invalid-token": () => ({
    badgeLabel: "Invalid token",
    badgeVariant: "destructive",
    title: "Invalid connector token",
    description:
      "The connector rejected the bearer token (HTTP 401). It may have restarted and rotated its token. Run the connector again and open the new connect link it prints.",
    actions: [{ kind: "disconnect", label: "Clear", variant: "outline" }],
  }),
  forbidden: () => ({
    badgeLabel: "Origin rejected",
    badgeVariant: "destructive",
    title: "Web origin not allowed",
    description:
      "The connector rejected this web origin (HTTP 403). Open the app from a configured allowed origin.",
    actions: [
      { kind: "retry", label: "Retry", variant: "default" },
      { kind: "disconnect", label: "Disconnect", variant: "outline" },
    ],
  }),
  "protocol-error": () => ({
    badgeLabel: "Unexpected response",
    badgeVariant: "destructive",
    title: "Unexpected connector response",
    description:
      "The Local connector returned a response the hosted frontend could not understand. Check that the connector and hosted frontend versions match, then retry.",
    actions: [
      { kind: "retry", label: "Retry", variant: "default" },
      { kind: "disconnect", label: "Disconnect", variant: "outline" },
    ],
  }),
  "connection-lost": (state) => ({
    badgeLabel: "Connection lost",
    badgeVariant: "destructive",
    title: "Connection lost",
    description: `Lost contact with the Local connector on port ${state.port}. Make sure it is still running, then reconnect.`,
    details: {
      label: "Last known connector",
      descriptor: state.descriptor,
      port: state.port,
    },
    actions: [
      { kind: "retry", label: "Reconnect", variant: "default" },
      { kind: "disconnect", label: "Disconnect", variant: "outline" },
    ],
  }),
  disconnected: (state) => ({
    badgeLabel: "Not connected",
    badgeVariant: "outline",
    title: "Not connected",
    description:
      state.notice === undefined
        ? defaultDisconnectedDescription
        : disconnectedDescriptions[state.notice],
    actions: [],
  }),
} satisfies StatusPresentationTable;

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
