import type { ReactNode } from "react";

export interface DeploymentPageHeaderProps {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}

export function DeploymentPageHeader({
  title,
  description,
  action,
}: DeploymentPageHeaderProps) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
          Deployment
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
          {title}
        </h1>
        <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
          {description}
        </p>
      </div>
      {action}
    </div>
  );
}
