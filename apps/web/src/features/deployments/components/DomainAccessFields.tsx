import { Badge } from "#/components/ui/badge.tsx";
import type { DnsMode } from "../deployment-form.ts";
import { DeploymentTextField } from "./DeploymentTextField.tsx";
import { SelectableCard } from "./SelectableCard.tsx";

interface DnsModeOption {
  readonly mode: DnsMode;
  readonly title: string;
  readonly description: string;
  readonly badge?: string;
}

const dnsModeOptions: readonly DnsModeOption[] = [
  {
    mode: "manual",
    title: "Manual DNS",
    description:
      "Create the DNS record pointing at the instance yourself after deployment.",
    badge: "Default",
  },
  {
    mode: "route53",
    title: "Route 53",
    description:
      "Create the hostname record automatically in an existing AWS Route 53 hosted zone.",
  },
];

export interface DomainAccessFieldsProps {
  readonly hostname: string;
  readonly hostnameError?: string;
  readonly dnsMode: DnsMode;
  readonly hostedZoneId: string;
  readonly hostedZoneIdError?: string;
  readonly onHostnameChange: (hostname: string) => void;
  readonly onDnsModeChange: (mode: DnsMode) => void;
  readonly onHostedZoneIdChange: (hostedZoneId: string) => void;
}

export function DomainAccessFields({
  hostname,
  hostnameError,
  dnsMode,
  hostedZoneId,
  hostedZoneIdError,
  onHostnameChange,
  onDnsModeChange,
  onHostedZoneIdChange,
}: DomainAccessFieldsProps) {
  return (
    <div className="space-y-4 rounded-lg border bg-muted/20 p-4">
      <DeploymentTextField
        id="access-hostname"
        label="Hostname"
        value={hostname}
        onChange={onHostnameChange}
        placeholder="opencode.example.com"
        error={hostnameError}
        help="Bare lowercase domain name without a scheme or path, for example opencode.example.com. Caddy serves it over HTTPS."
      />

      <fieldset className="m-0 space-y-2 border-0 p-0" aria-label="DNS mode">
        <legend className="text-sm font-medium">DNS</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {dnsModeOptions.map((option) => {
            const isSelected = dnsMode === option.mode;
            return (
              <SelectableCard
                key={option.mode}
                variant="compact"
                selected={isSelected}
                onSelect={() => onDnsModeChange(option.mode)}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{option.title}</span>
                  {isSelected && option.badge !== undefined && (
                    <Badge variant="secondary">{option.badge}</Badge>
                  )}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {option.description}
                </p>
              </SelectableCard>
            );
          })}
        </div>
      </fieldset>

      {dnsMode === "route53" && (
        <DeploymentTextField
          id="access-hosted-zone-id"
          label="Route 53 hosted zone ID"
          value={hostedZoneId}
          onChange={onHostedZoneIdChange}
          placeholder="Z1234567890ABC"
          error={hostedZoneIdError}
          help="Existing hosted zone ID for the hostname, for example Z1234567890ABC."
        />
      )}
    </div>
  );
}
