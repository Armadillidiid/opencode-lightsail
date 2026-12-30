import type {
  DeploymentDeletion,
  DeploymentSnapshot,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import { passwordRevealOf } from "./password-reveal.ts";
import type { DeploymentRecord, RegistryState } from "./registry.ts";

export const deletionView = (
  deletion: DeploymentDeletion,
): DeploymentDeletion => {
  switch (deletion.state) {
    case "failed":
      return { ...deletion, error: { ...deletion.error } };
    default:
      return { ...deletion };
  }
};

const baseRecordFields = (record: DeploymentRecord) => ({
  id: record.identity.id,
  stackId: record.identity.stackId,
  status: record.status,
  phase: record.phase,
  createdAt: record.createdAt,
  startedAt: record.startedAt,
  finishedAt: record.finishedAt,
  lastSeq: record.lastSeq,
  truncated: record.truncated,
  deletion: deletionView(record.deletion),
});

export const baseRecordView = (record: DeploymentRecord): DeploymentSummary =>
  baseRecordFields(record);

export const snapshotOf = (
  record: DeploymentRecord,
  afterSeq = 0,
): DeploymentSnapshot => ({
  ...baseRecordFields(record),
  events: record.events.filter((event) => event.seq > afterSeq),
  ...(record.outputs === undefined ? {} : { outputs: record.outputs }),
  ...(record.error === undefined ? {} : { error: record.error }),
  passwordReveal: passwordRevealOf(record.revealSlot),
});

export const listSummaries = (state: RegistryState): Array<DeploymentSummary> =>
  [...state.records.values()]
    .filter((record) => record.deletion.state !== "deleted")
    .sort((left, right) => right.order - left.order)
    .map(baseRecordView);
