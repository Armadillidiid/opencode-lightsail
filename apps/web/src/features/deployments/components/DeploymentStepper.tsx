import { DeploymentSteps, type DeploymentStep } from "../deployment-form.ts";

const stepTitles: Record<DeploymentStep, string> = {
  size: "Size",
  access: "Access",
  region: "Region",
  review: "Review",
};

export function DeploymentStepper({
  currentStep,
}: {
  readonly currentStep: DeploymentStep;
}) {
  const currentStepIndex = DeploymentSteps.indexOf(currentStep);
  return (
    <ol className="grid gap-2 sm:grid-cols-4" aria-label="Deployment steps">
      {DeploymentSteps.map((step, index) => {
        const isCurrent = step === currentStep;
        const isComplete = index < currentStepIndex;
        return (
          <li
            key={step}
            aria-current={isCurrent ? "step" : undefined}
            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
              isCurrent
                ? "border-foreground/25 bg-muted text-foreground"
                : "bg-background/60 text-muted-foreground"
            }`}
          >
            <span
              className={`flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                isCurrent
                  ? "bg-primary text-primary-foreground"
                  : isComplete
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                    : "bg-muted text-muted-foreground"
              }`}
            >
              {index + 1}
            </span>
            <span className="font-medium">{stepTitles[step]}</span>
          </li>
        );
      })}
    </ol>
  );
}
