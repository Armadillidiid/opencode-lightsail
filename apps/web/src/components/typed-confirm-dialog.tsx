import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Alert, AlertDescription } from "#/components/ui/alert.tsx";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog.tsx";
import { Input } from "#/components/ui/input.tsx";
import { Spinner } from "#/components/ui/spinner.tsx";

export const DefaultConfirmPhrase = "confirm";

export const isConfirmPhraseValid = (
  value: string,
  confirmPhrase: string = DefaultConfirmPhrase,
): boolean => value.trim() === confirmPhrase;

const failureMessage = (error: unknown): string =>
  error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "The operation failed. Try again.";

export interface TypedConfirmDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: ReactNode;
  readonly warning?: ReactNode;
  readonly confirmPhrase?: string;
  readonly confirmLabel?: string;
  readonly pendingLabel?: string;
  readonly formatError?: (error: unknown) => string;
  readonly onConfirm: () => Promise<void>;
}

/**
 * Shared destructive confirmation dialog that requires an exact, trimmed
 * confirmation phrase before enabling its action. Failures keep the dialog
 * open with an inline error so the operator can retry or cancel.
 */
export function TypedConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  warning,
  confirmPhrase = DefaultConfirmPhrase,
  confirmLabel = "Delete",
  pendingLabel = "Deleting",
  formatError = failureMessage,
  onConfirm,
}: TypedConfirmDialogProps) {
  const inputId = useId();
  const errorId = useId();
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const valid = isConfirmPhraseValid(value, confirmPhrase);

  const reset = () => {
    setValue("");
    setError(undefined);
  };

  const handleConfirm = async () => {
    if (!valid || pending) {
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      await onConfirm();
      if (mountedRef.current) {
        reset();
        onOpenChange(false);
      }
    } catch (failure) {
      if (mountedRef.current) {
        setError(formatError(failure));
      }
    } finally {
      if (mountedRef.current) {
        setPending(false);
      }
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) {
          if (!next) {
            reset();
          }
          onOpenChange(next);
        }
      }}
    >
      <AlertDialogContent size="default">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {warning}
        <div className="space-y-2">
          <label htmlFor={inputId} className="block text-sm font-medium">
            Type <span className="font-mono">{confirmPhrase}</span> to confirm
          </label>
          <Input
            id={inputId}
            value={value}
            disabled={pending}
            autoComplete="off"
            aria-invalid={error !== undefined}
            aria-describedby={error === undefined ? undefined : errorId}
            onChange={(event) => {
              setValue(event.currentTarget.value);
            }}
          />
        </div>
        {error !== undefined && (
          <Alert variant="destructive" id={errorId} role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant="destructive"
            disabled={!valid || pending}
            onClick={(event) => {
              event.preventDefault();
              void handleConfirm();
            }}
          >
            {pending ? (
              <>
                <Spinner className="size-3" aria-hidden="true" />
                {pendingLabel}
              </>
            ) : (
              confirmLabel
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
