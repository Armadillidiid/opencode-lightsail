import { cn } from "cn";
import type { ReactNode } from "react";

export interface SummaryItemProps {
  readonly label: string;
  readonly children: ReactNode;
  readonly valueClassName?: string;
}

export function SummaryItem({
  label,
  children,
  valueClassName,
}: SummaryItemProps) {
  return (
    <div className="rounded-lg border bg-muted/25 px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5", valueClassName)}>{children}</dd>
    </div>
  );
}
