import type { ReactNode } from "react";

export interface DeploymentStepSectionProps {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
}

export function DeploymentStepSection({
  id,
  title,
  description,
  children,
}: DeploymentStepSectionProps) {
  const titleId = `${id}-step-title`;
  return (
    <section className="space-y-4" aria-labelledby={titleId}>
      <div>
        <h2 id={titleId} className="text-base font-medium">
          {title}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}
