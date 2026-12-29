import { Check, Globe, Server } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "#/components/ui/badge.tsx";
import type { AccessMode, DnsMode } from "../deployment-form.ts";
import { DeploymentStepSection } from "./DeploymentStepSection.tsx";
import { DomainAccessFields } from "./DomainAccessFields.tsx";
import { SelectableCard } from "./SelectableCard.tsx";

interface AccessModeOption {
  readonly mode: AccessMode;
  readonly title: string;
  readonly spec: string;
  readonly description: string;
  readonly icon: ReactNode;
  readonly badge?: string;
}

const accessModeOptions: readonly AccessModeOption[] = [
  {
    mode: "http",
    title: "Caddy HTTP",
    spec: "exposure=caddy · tlsMode=http",
    description:
      "Plain HTTP on port 80 using the instance public IP. No hostname or DNS setup required.",
    icon: <Server className="size-4" aria-hidden="true" />,
    badge: "Default",
  },
  {
    mode: "domain",
    title: "Caddy Domain",
    spec: "exposure=caddy · tlsMode=auto",
    description:
      "Automatic HTTPS for a hostname you control, with manual DNS or an existing Route 53 hosted zone.",
    icon: <Globe className="size-4" aria-hidden="true" />,
  },
];

export interface AccessStepProps {
  readonly accessMode: AccessMode;
  readonly hostname: string;
  readonly hostnameError?: string;
  readonly dnsMode: DnsMode;
  readonly hostedZoneId: string;
  readonly hostedZoneIdError?: string;
  readonly onSelectAccessMode: (mode: AccessMode) => void;
  readonly onHostnameChange: (hostname: string) => void;
  readonly onDnsModeChange: (mode: DnsMode) => void;
  readonly onHostedZoneIdChange: (hostedZoneId: string) => void;
}

export function AccessStep({
  accessMode,
  hostname,
  hostnameError,
  dnsMode,
  hostedZoneId,
  hostedZoneIdError,
  onSelectAccessMode,
  onHostnameChange,
  onDnsModeChange,
  onHostedZoneIdChange,
}: AccessStepProps) {
  return (
    <DeploymentStepSection
      id="access"
      title="Access"
      description="Choose how Caddy exposes OpenCode. Caddy HTTP uses the instance public IP; Caddy Domain serves HTTPS for a hostname you control."
    >
      <fieldset
        className="m-0 grid min-w-0 gap-3 border-0 p-0 sm:grid-cols-2"
        aria-label="Access mode"
      >
        <legend className="sr-only">Access mode</legend>
        {accessModeOptions.map((option) => {
          const isSelected = accessMode === option.mode;
          return (
            <SelectableCard
              key={option.mode}
              selected={isSelected}
              onSelect={() => onSelectAccessMode(option.mode)}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                  <span className="flex size-9 items-center justify-center rounded-lg border bg-card">
                    {option.icon}
                  </span>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="font-medium">{option.title}</p>
                      {isSelected && (
                        <Check
                          className="size-3.5 text-primary"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <p className="font-mono text-xs text-muted-foreground">
                      {option.spec}
                    </p>
                  </div>
                </div>
                {option.badge !== undefined && (
                  <Badge variant="secondary" className="shrink-0">
                    {option.badge}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {option.description}
              </p>
            </SelectableCard>
          );
        })}
      </fieldset>

      {accessMode === "domain" && (
        <DomainAccessFields
          hostname={hostname}
          hostnameError={hostnameError}
          dnsMode={dnsMode}
          hostedZoneId={hostedZoneId}
          hostedZoneIdError={hostedZoneIdError}
          onHostnameChange={onHostnameChange}
          onDnsModeChange={onDnsModeChange}
          onHostedZoneIdChange={onHostedZoneIdChange}
        />
      )}
    </DeploymentStepSection>
  );
}
