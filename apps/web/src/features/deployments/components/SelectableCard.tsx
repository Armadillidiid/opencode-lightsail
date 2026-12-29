import { cn } from "cn";
import type { ReactNode } from "react";

export interface SelectableCardProps {
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly variant?: "card" | "compact";
  readonly children: ReactNode;
}

export function SelectableCard({
  selected,
  onSelect,
  variant = "card",
  children,
}: SelectableCardProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "text-left outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-muted/40",
        variant === "card"
          ? "flex h-full flex-col gap-3 rounded-xl border bg-card p-4 transition-[border-color,box-shadow,background-color] hover:bg-muted/30 aria-pressed:ring-2 aria-pressed:ring-primary/20"
          : "rounded-lg border bg-card p-3 transition-colors hover:bg-muted/30",
      )}
    >
      {children}
    </button>
  );
}
