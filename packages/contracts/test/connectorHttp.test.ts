import { describe, expect, it } from "vitest";
import {
  Api,
  ConnectorApi,
  ConnectorDescriptor,
  Health,
} from "../src/index.ts";

describe("connector HTTP contract", () => {
  it("exports stable domain-qualified schema identifiers", () => {
    expect(Health.ast.annotations?.identifier).toBe("Connector.Health");
    expect(ConnectorDescriptor.ast.annotations?.identifier).toBe(
      "Connector.Descriptor",
    );
  });

  it("uses the canonical schemas from the shared HTTP API", () => {
    expect(ConnectorApi).toBe(Api);

    const healthSchemas = [...Api.groups.system.endpoints.health.success];
    expect(healthSchemas).toHaveLength(1);
    expect(healthSchemas[0]?.ast.annotations?.identifier).toBe(
      Health.ast.annotations?.identifier,
    );

    const descriptorSchemas = [
      ...Api.groups.connector.endpoints.describe.success,
    ];
    expect(descriptorSchemas).toHaveLength(1);
    expect(descriptorSchemas[0]?.ast.annotations?.identifier).toBe(
      ConnectorDescriptor.ast.annotations?.identifier,
    );
  });
});
