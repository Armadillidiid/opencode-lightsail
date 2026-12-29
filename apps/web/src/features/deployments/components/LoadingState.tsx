import { Spinner } from "#/components/ui/spinner.tsx";

export function LoadingState({ label }: { readonly label: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner className="size-4" aria-label={label} />
      <span>{label}…</span>
    </div>
  );
}
