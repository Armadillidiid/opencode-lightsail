import { Outlet, createFileRoute } from "@tanstack/react-router";
import { AuthenticatedShell } from "#/features/app/AuthenticatedApp.tsx";
import { RequireConnectorSession } from "#/features/app/RequireConnectorSession.tsx";

export const Route = createFileRoute("/_authenticated")({
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  return (
    <RequireConnectorSession>
      <AuthenticatedShell>
        <Outlet />
      </AuthenticatedShell>
    </RequireConnectorSession>
  );
}
