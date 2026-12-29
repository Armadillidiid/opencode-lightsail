import type { ConnectorState } from "#/lib/connector-state.ts";

export type RootConnectorView = "connect-gate" | "app";

/** The root route shows the app only for an established Connector session. */
export const rootViewForConnectorState = (
  state: ConnectorState,
): RootConnectorView => (state.status === "connected" ? "app" : "connect-gate");

/** Initialization has settled once it is no longer reading/validating. */
export const isConnectorInitializationSettled = (
  state: ConnectorState,
): boolean => state.status !== "initializing" && state.status !== "connecting";

/**
 * The CLI handoff route replaces itself with the root route as soon as
 * initialization settles, including disconnected notices and typed failures.
 */
export const connectHandoffRedirect = (
  state: ConnectorState,
): "/" | undefined =>
  isConnectorInitializationSettled(state) ? "/" : undefined;

export type ProtectedRouteAccess = "allow" | "pending" | "redirect";

/**
 * Future authenticated routes use this policy: allow only a connected
 * session, wait while initialization/revalidation is in flight, and otherwise
 * gate back to "/".
 */
export const protectedRouteAccess = (
  state: ConnectorState,
): ProtectedRouteAccess => {
  if (state.status === "connected") {
    return "allow";
  }
  if (state.status === "initializing" || state.status === "connecting") {
    return "pending";
  }
  return "redirect";
};

export const protectedRouteRedirect = (
  state: ConnectorState,
): "/" | undefined =>
  protectedRouteAccess(state) === "redirect" ? "/" : undefined;
