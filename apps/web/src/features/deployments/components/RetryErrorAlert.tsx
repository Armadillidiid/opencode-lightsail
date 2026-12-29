import type { ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert.tsx";
import { Button } from "#/components/ui/button.tsx";

export interface RetryErrorAlertProps {
  readonly title: string;
  readonly message: ReactNode;
  readonly onRetry: () => void;
  readonly icon?: ReactNode;
}

export function RetryErrorAlert({
  title,
  message,
  onRetry,
  icon,
}: RetryErrorAlertProps) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span>{message}</span>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          {icon}
          Retry
        </Button>
      </AlertDescription>
    </Alert>
  );
}
