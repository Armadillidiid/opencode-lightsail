import { Navigate, createFileRoute } from "@tanstack/react-router";
import { Spinner } from "#/components/ui/spinner.tsx";
import { connectHandoffRedirect } from "#/features/connector/route-gate.ts";
import { useConnector } from "#/features/connector/use-connector.ts";

export const Route = createFileRoute("/connect")({
  component: ConnectHandoffRoute,
});

function ConnectHandoffRoute() {
  const { state } = useConnector();
  const redirectTo = connectHandoffRedirect(state);

  if (redirectTo !== undefined) {
    return <Navigate to="/" replace />;
  }

  const connecting =
    state.status === "connecting"
      ? `Validating the token with your Local connector on localhost:${state.port}…`
      : "Reading the connect link and clearing it from the address bar…";

  return (
    <main
      className="flex min-h-screen items-center justify-center bg-background p-6"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <div className="rounded-2xl border bg-card p-3 shadow-sm">
          <Spinner
            className="size-5"
            aria-label="Finishing connector handoff"
          />
        </div>
        <h1 className="text-lg font-semibold tracking-tight">
          Finishing connector handoff
        </h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {connecting}
        </p>
      </div>
    </main>
  );
}
