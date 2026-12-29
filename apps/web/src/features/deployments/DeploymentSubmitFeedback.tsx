import { Rocket } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { Button } from "#/components/ui/button.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";
import type { DeploymentSubmitFailure } from "./deployment-form.ts";

export function DeploymentSubmitFailureAlert({
  failure,
}: {
  readonly failure: DeploymentSubmitFailure;
}) {
  return (
    <Alert variant="destructive" data-failure-kind={failure.kind}>
      <AlertTitle>{failure.title}</AlertTitle>
      <AlertDescription>
        <p>{failure.message}</p>
        {failure.fieldErrors !== undefined &&
          failure.fieldErrors.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {failure.fieldErrors.map((error, index) => (
                <li key={`${error.field}-${index}`}>
                  <span className="font-mono">{error.field}</span>:{" "}
                  {error.message}
                </li>
              ))}
            </ul>
          )}
      </AlertDescription>
    </Alert>
  );
}

export interface DeploymentSubmitButtonProps {
  readonly submitting: boolean;
  readonly disabled?: boolean;
  readonly onDeploy: () => void;
}

export function DeploymentSubmitButton({
  submitting,
  disabled = false,
  onDeploy,
}: DeploymentSubmitButtonProps) {
  return (
    <Button
      type="button"
      onClick={onDeploy}
      disabled={submitting || disabled}
      aria-busy={submitting ? true : undefined}
    >
      {submitting ? (
        <Spinner className="size-4" aria-label="Starting deployment" />
      ) : (
        <Rocket className="size-4" aria-hidden="true" />
      )}
      {submitting ? "Starting deployment…" : "Deploy"}
    </Button>
  );
}
