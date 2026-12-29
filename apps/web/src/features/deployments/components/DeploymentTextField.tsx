import type { ReactNode } from "react";
import { Input } from "#/components/ui/input.tsx";
import { Label } from "#/components/ui/label.tsx";

export interface DeploymentTextFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly help: ReactNode;
  readonly error?: string;
  readonly placeholder?: string;
  readonly action?: ReactNode;
}

export function DeploymentTextField({
  id,
  label,
  value,
  onChange,
  help,
  error,
  placeholder,
  action,
}: DeploymentTextFieldProps) {
  const input = (
    <Input
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      autoComplete="off"
      spellCheck={false}
      aria-invalid={error !== undefined}
      aria-describedby={error === undefined ? `${id}-help` : `${id}-error`}
    />
  );

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {action === undefined ? (
        input
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {input}
          {action}
        </div>
      )}
      {error === undefined ? (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      ) : (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
