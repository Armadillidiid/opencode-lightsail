import { assert, it } from "@effect/vitest";
import { Effect, Option, Result, Layer, Redacted } from "effect";
import {
  decodeConnectorFragment,
  encodeConnectorFragment,
} from "@opencode-bazook/contracts";
import {
  ConnectorConnection,
  ConnectorFragmentError,
  parseConnectorFragment,
  takeConnectorFragment,
  type ConnectorHistoryLike,
  type ConnectorLocationLike,
} from "../src/connector/connection.ts";
import { connectorBaseUrl } from "../src/connector/credentials.ts";
import { ConnectorHttp, layerConnectorHttp } from "../src/connector/http.ts";
import {
  ConnectorStorageKey,
  layerConnectorStorage,
  makeConnectorStorage,
  type ConnectorKeyValueStorage,
} from "../src/connector/storage.ts";

const token = "B".repeat(43);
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

const makeHistory = () => {
  const calls: Array<{ data: unknown; url: string | URL | null | undefined }> =
    [];
  const history: ConnectorHistoryLike = {
    state: { keep: true },
    replaceState: (data, _unused, url) => {
      calls.push({ data, url });
    },
  };
  return { history, calls };
};

const locationWith = (
  hash: string,
  search = "",
  pathname = "/connect",
): ConnectorLocationLike => ({ hash, search, pathname });

const assertFragmentError = (
  result: Result.Result<unknown, ConnectorFragmentError>,
  reason?: ConnectorFragmentError["reason"],
): ConnectorFragmentError => {
  assert.isTrue(Result.isFailure(result));
  if (Result.isFailure(result)) {
    const error = result.failure;
    assert.instanceOf(error, ConnectorFragmentError);
    if (reason !== undefined) {
      assert.strictEqual(error.reason, reason);
    }
    assert.notInclude(JSON.stringify(error), token);
    assert.notInclude(String(error), token);
    return error;
  }
  throw new Error("expected fragment error");
};

it.effect("accepts the shared fragment encoder output", () =>
  Effect.sync(() => {
    const fragment = encodeConnectorFragment({
      token: Redacted.make(token),
      port,
    });
    const parsed = parseConnectorFragment(fragment);
    assert.isTrue(Result.isSuccess(parsed));
    const decoded = decodeConnectorFragment(fragment);
    assert.isTrue(Result.isSuccess(decoded));
  }),
);

it.effect("parses token and port from the fragment only", () =>
  Effect.sync(() => {
    const parsed = parseConnectorFragment("#token=" + token + "&port=" + port);
    assert.isTrue(Result.isSuccess(parsed));
    if (Result.isSuccess(parsed)) {
      assert.strictEqual(Redacted.value(parsed.success.token), token);
      assert.strictEqual(parsed.success.port, port);
    }

    assertFragmentError(
      parseConnectorFragment("#port=" + port + "&token=" + token),
      "malformed-fragment",
    );
  }),
);

it.effect(
  "rejects missing, malformed, duplicate, and extra fragment parameters",
  () =>
    Effect.sync(() => {
      assertFragmentError(parseConnectorFragment(""), "missing-fragment");
      assertFragmentError(parseConnectorFragment("#"), "missing-fragment");
      assertFragmentError(
        parseConnectorFragment("?token=" + token + "&port=" + port),
        "missing-fragment",
      );
      assertFragmentError(
        parseConnectorFragment("#token=" + token),
        "malformed-fragment",
      );
      assertFragmentError(
        parseConnectorFragment("#port=" + port),
        "malformed-fragment",
      );
      assertFragmentError(
        parseConnectorFragment(
          "#token=" + token + "&port=" + port + "&extra=1",
        ),
        "malformed-fragment",
      );
      assertFragmentError(
        parseConnectorFragment(
          "#token=" + token + "&token=" + token + "&port=" + port,
        ),
        "malformed-fragment",
      );
      assertFragmentError(
        parseConnectorFragment(
          "#token=" + token + "&port=" + port + "&port=" + port,
        ),
        "malformed-fragment",
      );
      assertFragmentError(
        parseConnectorFragment("#token=" + token + "&port=" + port + "&"),
        "malformed-fragment",
      );
      assertFragmentError(
        parseConnectorFragment("#token=" + token + "&port"),
        "malformed-fragment",
      );
      assertFragmentError(
        parseConnectorFragment("#token=" + token + "&port=%E0%A4%A"),
        "malformed-fragment",
      );
      assertFragmentError(
        parseConnectorFragment("#token=" + token + "&port=" + port + "&x=y"),
        "malformed-fragment",
      );
    }),
);

it.effect("rejects invalid tokens without leaking them", () =>
  Effect.sync(() => {
    const secret = "leaky-secret-value";
    for (const hash of [
      "#token=&port=" + port,
      "#token=bad%20token&port=" + port,
      "#token=bad/token&port=" + port,
      "#token=" + secret + "&port=" + port + "&extra=1",
    ]) {
      const result = parseConnectorFragment(hash);
      assert.isTrue(Result.isFailure(result));
      if (Result.isFailure(result)) {
        assert.notInclude(JSON.stringify(result.failure), secret);
        assert.notInclude(String(result.failure), secret);
      }
    }
    assertFragmentError(
      parseConnectorFragment("#token=bad%20token&port=" + port),
      "invalid-token",
    );
    assertFragmentError(
      parseConnectorFragment("#token=&port=" + port),
      "invalid-token",
    );
  }),
);

it.effect("validates port range and integer format", () =>
  Effect.sync(() => {
    for (const invalidPort of [
      "0",
      "65536",
      "-1",
      "1.5",
      "080",
      "abc",
      "",
      " 80",
      "+80",
      "1e3",
    ]) {
      assertFragmentError(
        parseConnectorFragment("#token=" + token + "&port=" + invalidPort),
        "invalid-port",
      );
    }
    for (const validPort of ["1", "48456", "65535"]) {
      const result = parseConnectorFragment(
        "#token=" + token + "&port=" + validPort,
      );
      assert.isTrue(Result.isSuccess(result));
      if (Result.isSuccess(result)) {
        assert.strictEqual(result.success.port, Number(validPort));
      }
    }
  }),
);

it.effect("ignores query tokens and strips the fragment before returning", () =>
  Effect.sync(() => {
    const { history, calls } = makeHistory();
    const result = takeConnectorFragment({
      location: locationWith(
        "#token=" + token + "&port=" + port,
        "?token=query-token&port=1&keep=1",
      ),
      history,
    });
    assert.isTrue(Result.isSuccess(result));
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(
      calls[0]?.url,
      "/connect?token=query-token&port=1&keep=1",
    );
    assert.deepStrictEqual(calls[0]?.data, { keep: true });

    const { history: queryHistory, calls: queryCalls } = makeHistory();
    const queryOnly = takeConnectorFragment({
      location: locationWith(
        "",
        "?token=" + token + "&port=" + port,
        "/connect",
      ),
      history: queryHistory,
    });
    assertFragmentError(queryOnly, "missing-fragment");
    assert.strictEqual(queryCalls.length, 0);
  }),
);

it.effect("strips an invalid fragment before returning an error", () =>
  Effect.sync(() => {
    const { history, calls } = makeHistory();
    const result = takeConnectorFragment({
      location: locationWith("#token=bad%20token&port=48456", "?keep=1"),
      history,
    });
    assertFragmentError(result, "invalid-token");
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0]?.url, "/connect?keep=1");
    assert.notInclude(String(calls[0]?.url), "bad");
  }),
);

it.effect(
  "takeFragment strips the fragment and returns an in-memory candidate without saving",
  () => {
    const events: string[] = [];
    const fake = makeFakeStorage();
    const customHistory: ConnectorHistoryLike = {
      state: null,
      replaceState: (_data, _unused, url) => {
        events.push("strip:" + String(url));
      },
    };
    const fetchImpl: typeof globalThis.fetch = async () => {
      events.push("network");
      return new Response(
        JSON.stringify({ name: "opencode-bazook", version: "0.1.0" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const connectionLayer = layerConnectorConnection.pipe(
      Layer.provide(layerConnectorStorage(fake.storage)),
    );

    return Effect.gen(function* () {
      const connection = yield* ConnectorConnection;
      const credentials = yield* connection.takeFragment({
        location: locationWith("#token=" + token + "&port=" + port, "?keep=1"),
        history: customHistory,
      });
      assert.deepStrictEqual(events, ["strip:/connect?keep=1"]);
      assert.strictEqual(fake.data.size, 0);
      assert.isTrue(Option.isNone(yield* connection.load()));
      assert.isTrue(Option.isNone(makeConnectorStorage(fake.storage).load()));

      const descriptor = yield* Effect.gen(function* () {
        const http = yield* ConnectorHttp;
        return yield* http.describe();
      }).pipe(
        Effect.provide(
          layerConnectorHttp({
            baseUrl: connectorBaseUrl(credentials.port),
            token: credentials.token,
            fetch: fetchImpl,
          }),
        ),
      );
      assert.deepStrictEqual(descriptor, {
        name: "opencode-bazook",
        version: "0.1.0",
      });
      assert.deepStrictEqual(events, ["strip:/connect?keep=1", "network"]);
      assert.strictEqual(fake.data.size, 0);
    }).pipe(Effect.provide(connectionLayer));
  },
);

it.effect(
  "takeFragment does not overwrite an existing saved connection before verification",
  () => {
    const fake = makeFakeStorage();
    makeConnectorStorage(fake.storage).save({
      token: Redacted.make(token),
      port: 1111,
    });
    const candidateToken = "D".repeat(43);
    const connectionLayer = layerConnectorConnection.pipe(
      Layer.provide(layerConnectorStorage(fake.storage)),
    );
    return Effect.gen(function* () {
      const connection = yield* ConnectorConnection;
      const candidate = yield* connection.takeFragment({
        location: locationWith("#token=" + candidateToken + "&port=2222"),
        history: makeHistory().history,
      });
      assert.strictEqual(Redacted.value(candidate.token), candidateToken);
      assert.strictEqual(candidate.port, 2222);
      const loaded = yield* connection.load();
      assert.strictEqual(loaded._tag, "Some");
      if (loaded._tag === "Some") {
        assert.strictEqual(Redacted.value(loaded.value.token), token);
        assert.strictEqual(loaded.value.port, 1111);
      }
      assert.strictEqual(
        fake.data.get(ConnectorStorageKey),
        JSON.stringify({ token, port: 1111 }),
      );
    }).pipe(Effect.provide(connectionLayer));
  },
);

it.effect(
  "connection service loads stored credentials without network activity",
  () => {
    const fake = makeFakeStorage();
    const storage = makeConnectorStorage(fake.storage);
    storage.save({ token: Redacted.make(token), port });
    const connectionLayer = layerConnectorConnection.pipe(
      Layer.provide(layerConnectorStorage(fake.storage)),
    );
    return Effect.gen(function* () {
      const connection = yield* ConnectorConnection;
      const loaded = yield* connection.load();
      assert.strictEqual(loaded._tag, "Some");
      if (loaded._tag === "Some") {
        assert.strictEqual(Redacted.value(loaded.value.token), token);
        assert.strictEqual(loaded.value.port, port);
      }
    }).pipe(Effect.provide(connectionLayer));
  },
);
