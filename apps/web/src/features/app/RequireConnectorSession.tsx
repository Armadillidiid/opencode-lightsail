import { Navigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Spinner } from "#/components/ui/spinner.tsx";
import { protectedRouteAccess } from "#/features/connector/route-gate.ts";
import { useConnector } from "#/features/connector/use-connector.ts";

/**
 * Guard/layout wrapper for future authenticated routes. Wait while a stored
 * Connector session is revalidated, render children only when connected, and
 * otherwise gate back to the root Connect gate.
 */
export function RequireConnectorSession({ children }: { children: ReactNode }) {
  const { state } = useConnector();
  const access = protectedRouteAccess(state);

  if (access === "pending") {
    return (
      <main
        className="flex min-h-screen items-center justify-center bg-background p-6"
        aria-busy="true"
      >
        <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
          <Spinner className="size-4" aria-label="Checking Connector session" />
          <span>Checking your Connector session…</span>
        </div>
      </main>
    );
  }

  if (access === "redirect") {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}
