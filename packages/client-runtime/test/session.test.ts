import { assert, it } from "@effect/vitest";
import { Duration, Effect, Layer, Redacted } from "effect";
import { encodeConnectorFragment } from "@opencode-bazook/contracts";
import { layerConnectorConnection } from "../src/connector/connection.ts";
import type { ConnectorCredentials } from "../src/connector/credentials.ts";
import { ConnectorUnauthorized } from "../src/connector/failure.ts";
import { layerConnectorHealth } from "../src/connector/health.ts";
import { layerConnectorHttpCache } from "../src/connector/http-cache.ts";
import {
  ConnectorSession,
  layerConnectorSession,
  type ConnectorSessionSink,
} from "../src/connector/session.ts";
import type {
  ConnectorHealthState,
  ConnectorState,
} from "../src/connector/session-state.ts";
import {
  ConnectorStorageKey,
  layerConnectorStorage,
  makeConnectorStorage,
  type ConnectorKeyValueStorage,
} from "../src/connector/storage.ts";

const tokenA = "A".repeat(43);
const tokenB = "B".repeat(43);
const descriptor = { name: "opencode-bazook", version: "0.1.0" };

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const descriptorResponse = (): Response => jsonResponse(descriptor);

const unauthorizedResponse = (): Response =>
  jsonResponse(
    {
      _tag: "ConnectorUnauthorized",
      message: "Missing or invalid bearer token",
      reason: "invalid_credential",
    },
    401,
  );

const installFragmentGlobals = (hash: string) => {
  const location = { pathname: "/connect", search: "", hash };
  const history = {
    state: null,
    replaceState: () => {},
  };
  const locationDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "location",
  );
  const historyDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "history",
  );
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: location,
  });
  Object.defineProperty(globalThis, "history", {
    configurable: true,
    value: history,
  });
  const restore = () => {
    if (locationDescriptor === undefined) {
      Reflect.deleteProperty(globalThis, "location");
    } else {
      Object.defineProperty(globalThis, "location", locationDescriptor);
    }
    if (historyDescriptor === undefined) {
      Reflect.deleteProperty(globalThis, "history");
    } else {
      Object.defineProperty(globalThis, "history", historyDescriptor);
    }
  };
  return { restore };
};

const makeFakeStorage = () => {
  const data = new Map<string, string>();
  const storage: ConnectorKeyValueStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
  return { storage, data };
};

const makeSink = (initial: ConnectorState = { status: "disconnected" }) => {
  let state = initial;
  let health: ConnectorHealthState = { status: "idle" };
  const states: ConnectorState[] = [];
  const sink: ConnectorSessionSink = {
    getState: () => state,
    setState: (next) => {
      states.push(next);
      state = next;
    },
    setHealthState: (next) => {
      health = next;
    },
  };
  return {
    sink,
    states,
    state: () => state,
    health: () => health,
  };
};

const makeLayer = (
  storage: ConnectorKeyValueStorage,
  fetchImpl: typeof globalThis.fetch,
) =>
  layerConnectorSession({
    timeout: Duration.millis(200),
    fetch: fetchImpl,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerConnectorConnection.pipe(
          Layer.provide(layerConnectorStorage(storage)),
        ),
        layerConnectorHttpCache,
        layerConnectorHealth,
      ),
    ),
  );

const saveStored = (
  storage: ConnectorKeyValueStorage,
  token: string,
  port: number,
) => {
  const saved = makeConnectorStorage(storage).save({
    token: Redacted.make(token),
    port,
  });
  assert.strictEqual(saved._tag, "Success");
};

interface RecordedRequest {
  readonly url: string;
  readonly authorization: string | null;
}

const makeFetch = (
  handler: (request: RecordedRequest) => Response | Promise<Response>,
) => {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const request: RecordedRequest = {
      url:
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url,
      authorization: new Headers(init?.headers).get("authorization"),
    };
    requests.push(request);
    return handler(request);
  };
  return { fetch: fetchImpl, requests };
};

it.effect(
  "initializes from the fragment and saves only after validation",
  () => {
    const fake = makeFakeStorage();
    const mock = makeFetch(() => descriptorResponse());
    const sink = makeSink({ status: "initializing" });
    const fragment = encodeConnectorFragment({
      token: Redacted.make(tokenA),
      port: 48456,
    });
    const browser = installFragmentGlobals(fragment);
    return Effect.gen(function* () {
      const session = yield* ConnectorSession;
      const result = yield* session.initialize(sink.sink);
      assert.deepStrictEqual(result, {
        status: "connected",
        port: 48456,
        descriptor,
      });
      assert.deepStrictEqual(
        sink.states.map((state) => state.status),
        ["initializing", "connecting", "connected"],
      );
      assert.strictEqual(mock.requests.length, 1);
      assert.strictEqual(mock.requests[0]?.authorization, "Bearer " + tokenA);
      assert.strictEqual(
        fake.data.get(ConnectorStorageKey),
        JSON.stringify({ token: tokenA, port: 48456 }),
      );
    }).pipe(
      Effect.provide(makeLayer(fake.storage, mock.fetch)),
      Effect.ensuring(Effect.sync(browser.restore)),
    );
  },
);

it.effect(
  "keeps a failed manual candidate in memory for retry over stored credentials",
  () => {
    const fake = makeFakeStorage();
    saveStored(fake.storage, tokenA, 1111);
    let calls = 0;
    const mock = makeFetch(() => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError("fetch failed");
      }
      return descriptorResponse();
    });
    const sink = makeSink();
    const candidate: ConnectorCredentials = {
      token: Redacted.make(tokenB),
      port: 2222,
    };
    return Effect.gen(function* () {
      const session = yield* ConnectorSession;
      yield* session.authenticate(candidate, sink.sink);
      assert.deepStrictEqual(sink.state(), {
        status: "unreachable",
        port: 2222,
        reason: "unreachable",
      });
      assert.strictEqual(
        fake.data.get(ConnectorStorageKey),
        JSON.stringify({ token: tokenA, port: 1111 }),
      );

      yield* session.revalidate(null, sink.sink);
      assert.deepStrictEqual(sink.state(), {
        status: "connected",
        port: 2222,
        descriptor,
      });
      assert.strictEqual(mock.requests.length, 2);
      assert.strictEqual(mock.requests[1]?.authorization, "Bearer " + tokenB);
      assert.include(mock.requests[1]?.url ?? "", ":2222/");
      assert.strictEqual(
        fake.data.get(ConnectorStorageKey),
        JSON.stringify({ token: tokenB, port: 2222 }),
      );
    }).pipe(Effect.provide(makeLayer(fake.storage, mock.fetch)));
  },
);

it.effect(
  "moves a connected session to connection-lost on a failed background monitor",
  () => {
    const fake = makeFakeStorage();
    saveStored(fake.storage, tokenA, 48456);
    let calls = 0;
    const mock = makeFetch(() => {
      calls += 1;
      if (calls === 1) {
        return descriptorResponse();
      }
      throw new TypeError("fetch failed");
    });
    const sink = makeSink();
    return Effect.gen(function* () {
      const session = yield* ConnectorSession;
      yield* session.initialize(sink.sink);
      assert.strictEqual(sink.state().status, "connected");

      yield* session.monitor({ descriptor, port: 48456 }, sink.sink);
      assert.deepStrictEqual(sink.state(), {
        status: "connection-lost",
        port: 48456,
        descriptor,
      });
      assert.strictEqual(
        fake.data.get(ConnectorStorageKey),
        JSON.stringify({ token: tokenA, port: 48456 }),
      );
    }).pipe(Effect.provide(makeLayer(fake.storage, mock.fetch)));
  },
);

it.effect("clears a stored session rejected with 401", () => {
  const fake = makeFakeStorage();
  saveStored(fake.storage, tokenA, 48456);
  const mock = makeFetch(() => unauthorizedResponse());
  const sink = makeSink();
  return Effect.gen(function* () {
    const session = yield* ConnectorSession;
    yield* session.initialize(sink.sink);
    assert.deepStrictEqual(sink.state(), {
      status: "invalid-token",
      port: 48456,
    });
    assert.strictEqual(fake.data.has(ConnectorStorageKey), false);
  }).pipe(Effect.provide(makeLayer(fake.storage, mock.fetch)));
});

it.effect(
  "probes health without authorization and reports detected or unreachable",
  () => {
    const fake = makeFakeStorage();
    let calls = 0;
    const mock = makeFetch(() => {
      calls += 1;
      return calls === 1
        ? jsonResponse({ status: "ok" })
        : Promise.reject(new TypeError("fetch failed"));
    });
    const sink = makeSink();
    return Effect.gen(function* () {
      const session = yield* ConnectorSession;
      yield* session.probeHealth(48456, sink.sink);
      assert.deepStrictEqual(sink.health(), {
        status: "detected",
        port: 48456,
      });
      assert.strictEqual(mock.requests[0]?.authorization, null);
      assert.include(mock.requests[0]?.url ?? "", "/health");

      yield* session.probeHealth(48456, sink.sink);
      assert.deepStrictEqual(sink.health(), {
        status: "unreachable",
        port: 48456,
        reason: "unreachable",
      });
    }).pipe(Effect.provide(makeLayer(fake.storage, mock.fetch)));
  },
);

it.effect("rejects active HTTP access without a stored session", () => {
  const fake = makeFakeStorage();
  const mock = makeFetch(() => descriptorResponse());
  return Effect.gen(function* () {
    const session = yield* ConnectorSession;
    const error = yield* Effect.flip(session.activeHttp());
    assert.instanceOf(error, ConnectorUnauthorized);
    assert.strictEqual(error.reason, "missing_credential");
  }).pipe(Effect.provide(makeLayer(fake.storage, mock.fetch)));
});
