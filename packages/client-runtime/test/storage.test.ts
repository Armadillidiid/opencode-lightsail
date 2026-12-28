import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted } from "effect";
import {
  browserSessionStorage,
  ConnectorConnection,
  ConnectorStorageKey,
  layerConnectorConnection,
  layerConnectorStorage,
  makeConnectorStorage,
  type ConnectorKeyValueStorage,
} from "../src/index.ts";

const token = "C".repeat(43);
const port = 48456;

const makeFakeStorage = () => {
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

it.effect("saves and loads credentials in memory and sessionStorage", () =>
  Effect.sync(() => {
    const fake = makeFakeStorage();
    const storage = makeConnectorStorage(fake.storage);
    const credentials = { token: Redacted.make(token), port };

    storage.save(credentials);
    assert.isTrue(fake.data.has(ConnectorStorageKey));
    const storedRaw = fake.data.get(ConnectorStorageKey) ?? "";
    assert.include(storedRaw, token);

    const memoryLoaded = storage.load();
    assert.isTrue(Option.isSome(memoryLoaded));
    if (Option.isSome(memoryLoaded)) {
      assert.strictEqual(Redacted.value(memoryLoaded.value.token), token);
      assert.strictEqual(memoryLoaded.value.port, port);
    }

    const reloadedAdapter = makeConnectorStorage(fake.storage);
    const sessionLoaded = reloadedAdapter.load();
    assert.isTrue(Option.isSome(sessionLoaded));
    if (Option.isSome(sessionLoaded)) {
      assert.strictEqual(Redacted.value(sessionLoaded.value.token), token);
      assert.strictEqual(sessionLoaded.value.port, port);
    }

    storage.clear();
    assert.isFalse(fake.data.has(ConnectorStorageKey));
    assert.isTrue(Option.isNone(storage.load()));
    assert.isTrue(Option.isNone(makeConnectorStorage(fake.storage).load()));
  }),
);

it.effect("rejects and clears invalid stored session data", () =>
  Effect.sync(() => {
    const fake = makeFakeStorage();
    fake.data.set(ConnectorStorageKey, "{not-json");
    const storage = makeConnectorStorage(fake.storage);
    assert.isTrue(Option.isNone(storage.load()));
    assert.isFalse(fake.data.has(ConnectorStorageKey));

    fake.data.set(ConnectorStorageKey, JSON.stringify({ token, port: 70000 }));
    assert.isTrue(Option.isNone(storage.load()));
    assert.isFalse(fake.data.has(ConnectorStorageKey));
  }),
);

it.effect("uses only sessionStorage and never localStorage", () =>
  Effect.sync(() => {
    const session = makeFakeStorage();
    const local = makeFakeStorage();
    const sessionDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "sessionStorage",
    );
    const localDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage",
    );
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: session.storage,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: local.storage,
    });
    try {
      const resolved = browserSessionStorage();
      assert.strictEqual(resolved, session.storage);
      const storage = makeConnectorStorage(resolved);
      storage.save({ token: Redacted.make(token), port });
      storage.load();
      storage.clear();
      assert.isAbove(session.calls.length, 0);
      assert.strictEqual(local.calls.length, 0);
    } finally {
      if (sessionDescriptor === undefined) {
        Reflect.deleteProperty(globalThis, "sessionStorage");
      } else {
        Object.defineProperty(globalThis, "sessionStorage", sessionDescriptor);
      }
      if (localDescriptor === undefined) {
        Reflect.deleteProperty(globalThis, "localStorage");
      } else {
        Object.defineProperty(globalThis, "localStorage", localDescriptor);
      }
    }
  }),
);

it.effect("does not reconnect from another tab or localStorage", () =>
  Effect.sync(() => {
    const previousTab = makeFakeStorage();
    const newTabSession = makeFakeStorage();
    const local = makeFakeStorage();
    const previousStorage = makeConnectorStorage(previousTab.storage);
    previousStorage.save({ token: Redacted.make(token), port });
    local.storage.setItem(ConnectorStorageKey, JSON.stringify({ token, port }));

    const newTabStorage = makeConnectorStorage(newTabSession.storage);
    assert.isTrue(Option.isNone(newTabStorage.load()));
    assert.strictEqual(local.calls.length, 1);
  }),
);

it.effect(
  "disconnect clears memory, sessionStorage, and connection state",
  () => {
    const fake = makeFakeStorage();
    const connectionLayer = layerConnectorConnection.pipe(
      Layer.provide(layerConnectorStorage(fake.storage)),
    );
    return Effect.gen(function* () {
      const connection = yield* ConnectorConnection;
      yield* connection.connect({ token: Redacted.make(token), port });
      assert.strictEqual(fake.data.has(ConnectorStorageKey), true);
      assert.strictEqual((yield* connection.getState()).status, "connected");

      yield* connection.disconnect();
      assert.strictEqual(fake.data.has(ConnectorStorageKey), false);
      assert.strictEqual((yield* connection.getState()).status, "disconnected");
      assert.isTrue(Option.isNone(makeConnectorStorage(fake.storage).load()));
    }).pipe(Effect.provide(connectionLayer));
  },
);

it.effect(
  "a new connection service starts disconnected until load is called",
  () => {
    const fake = makeFakeStorage();
    makeConnectorStorage(fake.storage).save({
      token: Redacted.make(token),
      port,
    });
    const connectionLayer = layerConnectorConnection.pipe(
      Layer.provide(layerConnectorStorage(fake.storage)),
    );
    let fetchCalls = 0;
    const fetchImpl: typeof globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 200 });
    };
    return Effect.gen(function* () {
      const connection = yield* ConnectorConnection;
      assert.deepStrictEqual(yield* connection.getState(), {
        status: "disconnected",
      });
      const loaded = yield* connection.load();
      assert.isTrue(Option.isSome(loaded));
      assert.strictEqual((yield* connection.getState()).status, "connected");
      assert.strictEqual(fetchCalls, 0);
      assert.isDefined(fetchImpl);
    }).pipe(Effect.provide(connectionLayer));
  },
);
