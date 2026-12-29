import { useState } from "react";
import type { ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "cn";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card.tsx";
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
import { Separator } from "#/components/ui/separator.tsx";
import type { CopyOutcome } from "./clipboard.ts";
import {
  buildConnectorCommand,
  defaultConnectorPort,
  defaultPackageManager,
  isPackageManagerId,
  packageManagerOptions,
  type PackageManagerId,
} from "./commands.ts";
import { useCopyFeedback } from "./use-copy-feedback.ts";

const packageManagerItems = packageManagerOptions.map((option) => ({
  value: option.id,
  label: option.label,
}));

const copyFeedback: Record<CopyOutcome, string> = {
  copied: "Command copied to clipboard.",
  failed:
    "Couldn't copy automatically. Select the command and copy it manually.",
};

export interface SetupCommandCardProps {
  readonly port: number;
  readonly children?: ReactNode;
}

export function SetupCommandCard({ port, children }: SetupCommandCardProps) {
  const [packageManager, setPackageManager] = useState<PackageManagerId>(
    defaultPackageManager,
  );
  const command = buildConnectorCommand(packageManager, port);
  const { outcome: copyOutcome, copy } = useCopyFeedback(command);
  const copyLabel =
    copyOutcome === "copied"
      ? "Copied"
      : copyOutcome === "failed"
        ? "Retry copy"
        : "Copy";

  return (
    <Card className="bg-card/90 shadow-sm backdrop-blur-sm">
      <CardHeader className="gap-1.5">
        <div className="flex items-center gap-2">
          <span className="flex size-6 items-center justify-center rounded-md bg-muted text-xs font-semibold text-muted-foreground">
            1
          </span>
          <CardTitle>Start the Local connector</CardTitle>
        </div>
        <CardDescription>
          Run this in a terminal on the machine that hosts the connector. It
          listens only on loopback.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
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
                  setPackageManager(value);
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
              onClick={() => {
                void copy();
              }}
            >
              {copyOutcome === "copied" ? (
                <Check className="size-3.5" aria-hidden="true" />
              ) : (
                <Copy className="size-3.5" aria-hidden="true" />
              )}
              <span>{copyLabel}</span>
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
            {copyOutcome === undefined
              ? `Pass --port <n> to listen somewhere other than ${defaultConnectorPort}.`
              : copyFeedback[copyOutcome]}
          </p>
        </div>

        <Separator />

        {children}
      </CardContent>
    </Card>
  );
}
