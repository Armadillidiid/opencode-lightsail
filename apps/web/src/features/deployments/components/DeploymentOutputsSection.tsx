import type { DeploymentOutputs } from "@opencode-bazook/contracts";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { deploymentOutputEntries } from "../deployment-progress.ts";
import { SummaryItem } from "./SummaryItem.tsx";

export interface DeploymentOutputsSectionProps {
  readonly outputs: DeploymentOutputs | undefined;
}

export function DeploymentOutputsSection({
  outputs,
}: DeploymentOutputsSectionProps) {
  return (
    <section aria-labelledby="deployment-outputs-title" className="space-y-3">
      <div>
        <h2 id="deployment-outputs-title" className="text-base font-medium">
          Deployment outputs
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          OpenCode is ready. Use the URL below to open it.
        </p>
      </div>
      {outputs !== undefined ? (
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {deploymentOutputEntries(outputs).map((entry) => (
            <SummaryItem
              key={entry.key}
              label={entry.label}
              valueClassName="break-all font-mono text-[13px]"
            >
              {entry.href === undefined ? (
                <span>{entry.value}</span>
              ) : (
                <a
                  href={entry.href}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="underline underline-offset-4 hover:text-foreground"
                >
                  {entry.value}
                </a>
              )}
            </SummaryItem>
          ))}
        </dl>
      ) : (
        <Alert>
          <AlertTitle>Outputs unavailable</AlertTitle>
          <AlertDescription>
            The deployment succeeded, but its outputs were not included in the
            snapshot.
          </AlertDescription>
        </Alert>
      )}
    </section>
  );
}
