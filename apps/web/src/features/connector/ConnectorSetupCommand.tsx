import { Check, Copy } from "lucide-react";
import { cn } from "cn";
import { Button } from "#/components/ui/button.tsx";
import { Label } from "#/components/ui/label.tsx";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select.tsx";
import type { CopyOutcome } from "./clipboard.ts";
import {
  isPackageManagerId,
  packageManagerOptions,
  type PackageManagerId,
} from "./commands.ts";
import { copyButtonLabel, copyNoticeMessage } from "./copy-feedback.ts";

const packageManagerItems = packageManagerOptions.map((option) => ({
  value: option.id,
  label: option.label,
}));

export interface ConnectorSetupCommandProps {
  readonly packageManager: PackageManagerId;
  readonly onPackageManagerChange: (packageManager: PackageManagerId) => void;
  readonly command: string;
  readonly copyOutcome: CopyOutcome | undefined;
  readonly onCopy: () => void;
}

export function ConnectorSetupCommand({
  packageManager,
  onPackageManagerChange,
  command,
  copyOutcome,
  onCopy,
}: ConnectorSetupCommandProps) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label
          htmlFor="connector-package-manager"
          className="text-xs font-medium uppercase tracking-wide text-muted-foreground"
        >
          Package manager
        </Label>
        <Select
          value={packageManager}
          onValueChange={(value) => {
            if (isPackageManagerId(value)) {
              onPackageManagerChange(value);
            }
          }}
          items={packageManagerItems}
        >
          <SelectTrigger
            id="connector-package-manager"
            className="h-8 w-28 bg-background"
            aria-label="Package manager"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {packageManagerOptions.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-start gap-2 rounded-xl border bg-muted/45 p-2 sm:items-center">
        <span
          className="hidden select-none pl-1.5 font-mono text-sm text-muted-foreground sm:inline"
          aria-hidden="true"
        >
          $
        </span>
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap px-1.5 py-1.5 font-mono text-[13px] leading-5 text-foreground">
          {command}
        </code>
        <Button
          type="button"
          variant={copyOutcome === "copied" ? "secondary" : "outline"}
          size="sm"
          className="shrink-0"
          onClick={onCopy}
        >
          {copyOutcome === "copied" ? (
            <Check className="size-3.5" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
          <span>{copyButtonLabel(copyOutcome)}</span>
        </Button>
      </div>
      <p
        aria-live="polite"
        className={cn(
          "min-h-4 text-xs",
          copyOutcome === "failed"
            ? "text-destructive"
            : "text-muted-foreground",
        )}
      >
        {copyNoticeMessage(copyOutcome)}
      </p>
    </div>
  );
}
