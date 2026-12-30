import {
  makeConnectorStorage,
  type ConnectorKeyValueStorage,
} from "@opencode-bazook/client-runtime/connector/storage";
import { Redacted } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { createConnectorAtoms } from "#/lib/connector.ts";

export const testConnectorToken = "A".repeat(43);
export const testConnectorPort = 48456;

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

export interface FakeConnectorStorage {
  readonly storage: ConnectorKeyValueStorage;
  readonly data: Map<string, string>;
  readonly calls: string[];
}

export const makeFakeStorage = (): FakeConnectorStorage => {
  const data = new Map<string, string>();
  const calls: string[] = [];
  const storage: ConnectorKeyValueStorage = {
    getItem: (key) => {
      calls.push("get:" + key);
      return data.get(key) ?? null;
    },
    setItem: (key, value) => {
      calls.push("set:" + key);
      data.set(key, value);
    },
    removeItem: (key) => {
      calls.push("remove:" + key);
      data.delete(key);
    },
  };
  return { storage, data, calls };
};

export interface RecordedConnectorRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
}

export type ConnectorFetchHandler = (
  request: RecordedConnectorRequest,
) => Response | Promise<Response>;

export const createConnectorTestHarness = (handler: ConnectorFetchHandler) => {
  const fake = makeFakeStorage();
  makeConnectorStorage(fake.storage).save({
    token: Redacted.make(testConnectorToken),
    port: testConnectorPort,
  });
  fake.calls.length = 0;
  const requests: RecordedConnectorRequest[] = [];
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const request: RecordedConnectorRequest = {
      method: init?.method ?? "GET",
      url,
      authorization: new Headers(init?.headers).get("authorization"),
    };
    requests.push(request);
    return handler(request);
  };
  const atoms = createConnectorAtoms({
    sessionStorage: fake.storage,
    fetch: fetchImpl,
  });
  const registry = AtomRegistry.make();
  return { atoms, registry, fake, requests };
};

export type ConnectorTestHarness = ReturnType<
  typeof createConnectorTestHarness
>;
