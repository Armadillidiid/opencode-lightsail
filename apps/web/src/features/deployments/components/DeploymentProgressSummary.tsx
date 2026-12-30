import type { DeploymentSnapshot } from "@opencode-bazook/contracts";
import { deploymentProgressPresentation } from "../deployment-progress.ts";
import { SummaryItem } from "./SummaryItem.tsx";

export interface DeploymentProgressSummaryProps {
  readonly snapshot: DeploymentSnapshot;
  readonly eventCount: number;
}

export function DeploymentProgressSummary({
  snapshot,
  eventCount,
}: DeploymentProgressSummaryProps) {
  const progress = deploymentProgressPresentation({
    status: snapshot.status,
    phase: snapshot.phase,
  });
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
      <SummaryItem label="Progress" valueClassName="font-medium">
        {progress.label}
      </SummaryItem>
      <SummaryItem label="Stack" valueClassName="font-mono text-[13px]">
        {snapshot.stackId}
      </SummaryItem>
      <SummaryItem label="Created" valueClassName="font-mono text-[12px]">
        {snapshot.createdAt}
      </SummaryItem>
      <SummaryItem label="Started" valueClassName="font-mono text-[12px]">
        {snapshot.startedAt ?? "Not started"}
      </SummaryItem>
      <SummaryItem label="Finished" valueClassName="font-mono text-[12px]">
        {snapshot.finishedAt ?? "Not finished"}
      </SummaryItem>
      <SummaryItem label="Last event" valueClassName="font-mono text-[13px]">
        {snapshot.lastSeq}
      </SummaryItem>
      <SummaryItem label="Events" valueClassName="font-mono text-[13px]">
        {eventCount}
      </SummaryItem>
    </dl>
  );
}
