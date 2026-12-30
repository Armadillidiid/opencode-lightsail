import {
  Check,
  CircleAlert,
  LockKeyhole,
  Monitor,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import { ConnectorOrigin } from "@opencode-bazook/client-runtime/connector/credentials";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card.tsx";

export function ConnectorHelpPanel() {
  return (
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
              <span className="font-medium">Chrome and Edge</span> can call the
              loopback HTTP connector from an HTTPS page.
            </p>
          </div>
          <div className="flex gap-2.5">
            <CircleAlert
              className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden="true"
            />
            <p>
              <span className="font-medium">Safari and Brave</span> may block
              loopback HTTP requests. Disable shields in Brave or switch to
              Chrome/Edge.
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
              <span className="font-mono text-xs">{ConnectorOrigin}</span>.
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
            <li>Keep the connector terminal open while you use this tab.</li>
            <li>
              Open the connect link it prints, or paste the token in the form.
            </li>
            <li>
              The token is validated with the protected describe endpoint before
              a Connector session is saved.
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
            The token stays in memory and this tab&apos;s sessionStorage only.
            It is never written to localStorage or cookies and never sent to the
            hosted frontend server. Connect links are stripped from the address
            bar before validation.
          </p>
        </div>
      </div>
    </div>
  );
}
