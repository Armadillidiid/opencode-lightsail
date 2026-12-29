import { ShieldCheck } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "#/components/ui/card.tsx";
import type { AwsIdentityLoadState } from "../hooks/use-aws-identity.ts";
import { LoadingState } from "./LoadingState.tsx";
import { RetryErrorAlert } from "./RetryErrorAlert.tsx";
import { SummaryItem } from "./SummaryItem.tsx";

export interface DeploymentIdentityCardProps {
  readonly state: AwsIdentityLoadState;
  readonly onRetry: () => void;
}

export function DeploymentIdentityCard({
  state,
  onRetry,
}: DeploymentIdentityCardProps) {
  return (
    <Card size="sm" className="bg-card/85">
      <CardHeader>
        <div className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-muted">
            <ShieldCheck className="size-3.5" aria-hidden="true" />
          </span>
          <div>
            <CardTitle>Target AWS account</CardTitle>
            <CardDescription>
              Resolved by the Local connector from your AWS identity.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {state.status === "success" ? (
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <SummaryItem label="Account" valueClassName="font-mono text-[13px]">
              {state.identity.account}
            </SummaryItem>
            <SummaryItem
              label="Account default region"
              valueClassName="font-mono text-[13px]"
            >
              {state.identity.defaultRegion}
            </SummaryItem>
            <SummaryItem
              label="Profile"
              valueClassName="truncate font-mono text-[13px]"
            >
              {state.identity.profile ?? "default"}
            </SummaryItem>
          </dl>
        ) : state.status === "failure" ? (
          <RetryErrorAlert
            title="Could not load AWS identity"
            message={state.message}
            onRetry={onRetry}
          />
        ) : (
          <LoadingState label="Loading AWS identity" />
        )}
      </CardContent>
    </Card>
  );
}
