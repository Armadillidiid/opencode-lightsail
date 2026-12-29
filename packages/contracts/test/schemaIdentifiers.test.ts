import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import * as Contracts from "../src/index.ts";

const expectedIdentifiers: Readonly<Record<string, string>> = {
  AwsIdentity: "Connector.AwsIdentity",
  ConnectorConflict: "ConnectorConflict",
  ConnectorConflictKind: "Connector.ConflictKind",
  ConnectorCredentials: "Connector.Credentials",
  ConnectorDescriptor: "Connector.Descriptor",
  ConnectorForbidden: "ConnectorForbidden",
  ConnectorForbiddenReason: "Connector.ForbiddenReason",
  ConnectorFragmentError: "ConnectorFragmentError",
  ConnectorFragmentErrorReason: "Connector.FragmentErrorReason",
  ConnectorInternalError: "ConnectorInternalError",
  ConnectorInvalidRequest: "ConnectorInvalidRequest",
  ConnectorNotFound: "ConnectorNotFound",
  ConnectorPasswordRevealUnavailable: "ConnectorPasswordRevealUnavailable",
  ConnectorPort: "Connector.Port",
  ConnectorPortString: "Connector.PortString",
  ConnectorToken: "Connector.Token",
  ConnectorUnauthorized: "ConnectorUnauthorized",
  ConnectorUnauthorizedReason: "Connector.UnauthorizedReason",
  DeploymentCreated: "Connector.DeploymentCreated",
  DeploymentDeletion: "Connector.DeploymentDeletion",
  DeploymentDeletionState: "Connector.DeploymentDeletionState",
  DeploymentError: "Connector.DeploymentError",
  DeploymentErrorKind: "Connector.DeploymentErrorKind",
  DeploymentEvent: "Connector.DeploymentEvent",
  DeploymentEventLevel: "Connector.DeploymentEventLevel",
  DeploymentHostedZoneId: "Connector.DeploymentHostedZoneId",
  DeploymentHostname: "Connector.DeploymentHostname",
  DeploymentOutputs: "Connector.DeploymentOutputs",
  DeploymentPasswordReveal: "Connector.DeploymentPasswordReveal",
  DeploymentPasswordRevealResponse:
    "Connector.DeploymentPasswordRevealResponse",
  DeploymentPhase: "Connector.DeploymentPhase",
  DeploymentQuery: "Connector.DeploymentQuery",
  DeploymentRegion: "Connector.DeploymentRegion",
  DeploymentRequest: "Connector.DeploymentRequest",
  DeploymentSnapshot: "Connector.DeploymentSnapshot",
  DeploymentStatus: "Connector.DeploymentStatus",
  DeploymentSummary: "Connector.DeploymentSummary",
  Health: "Connector.Health",
  InvalidConnectorCredentials: "InvalidConnectorCredentials",
  InvalidConnectorPort: "InvalidConnectorPort",
  PasswordRevealUnavailableReason: "Connector.PasswordRevealUnavailableReason",
  RevealDeploymentPasswordSuccess: "Connector.RevealDeploymentPasswordSuccess",
};

const exportedSchemaEntries = (): ReadonlyArray<
  readonly [string, Schema.Top]
> => {
  const entries: Array<readonly [string, Schema.Top]> = [];
  for (const [name, value] of Object.entries(Contracts)) {
    if (Schema.isSchema(value)) {
      entries.push([name, value]);
    }
  }
  return entries.sort(([left], [right]) => left.localeCompare(right));
};

describe("contract schema identifiers", () => {
  it("gives every exported schema a stable domain identifier", () => {
    const actual: Record<string, string | undefined> = {};
    for (const [name, schema] of exportedSchemaEntries()) {
      actual[name] = Schema.resolveAnnotations(schema)?.identifier;
    }
    expect(actual).toEqual(expectedIdentifiers);
  });

  it("keeps public schema identifiers unique", () => {
    const namesByIdentifier = new Map<string, Array<string>>();
    for (const [name, schema] of exportedSchemaEntries()) {
      const identifier = Schema.resolveAnnotations(schema)?.identifier;
      if (identifier === undefined) {
        continue;
      }
      const names = namesByIdentifier.get(identifier) ?? [];
      names.push(name);
      namesByIdentifier.set(identifier, names);
    }
    const duplicates = [...namesByIdentifier.entries()].filter(
      ([, names]) => names.length > 1,
    );
    expect(duplicates).toEqual([]);
  });
});
