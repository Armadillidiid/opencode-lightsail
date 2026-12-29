import { assert, it } from "@effect/vitest";
import { Duration, Effect, Redacted } from "effect";
import {
  ConnectorForbidden,
  ConnectorHealth,
  ConnectorHttp,
  ConnectorHttpCache,
  ConnectorInvalidRequest,
  ConnectorProtocolError,
  ConnectorTimeout,
  ConnectorUnauthorized,
  ConnectorUnreachable,
  layerConnectorHealth,
  layerConnectorHttp,
  layerConnectorHttpCache,
} from "../src/index.ts";

const token = "A".repeat(43);
const baseUrl = "http://127.0.0.1:48456";

interface RecordedRequest {
  readonly url: string;
  readonly authorization: string | null;
  readonly b3: string | null;
  readonly traceparent: string | null;
  readonly credentials: RequestInit["credentials"];
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const unauthorizedResponse = () =>
  jsonResponse(
    {
      _tag: "ConnectorUnauthorized",
      message: "Missing or invalid bearer token",
      reason: "invalid_credential",
    },
    401,
  );

const forbiddenResponse = () =>
  jsonResponse(
    {
      _tag: "ConnectorForbidden",
      message: "Origin not allowed",
      reason: "origin_not_allowed",
    },
    403,
  );

const invalidRequestResponse = () =>
  jsonResponse(
    {
      _tag: "ConnectorInvalidRequest",
      message: "Expected a valid request body",
      kind: "Payload",
    },
    400,
  );

const makeFetch = (
  handler: (
    request: RecordedRequest,
    init: RequestInit | undefined,
  ) => Promise<Response> | Response,
) => {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const request: RecordedRequest = {
      url:
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url,
      authorization: headers.get("authorization"),
      b3: headers.get("b3"),
      traceparent: headers.get("traceparent"),
      credentials: init?.credentials,
    };
    requests.push(request);
    return handler(request, init);
  };
  return { fetch: fetchImpl, requests };
};

const assertTokenNotLeaked = (error: unknown, secret: string): void => {
  assert.notInclude(String(error), secret);
  assert.notInclude(JSON.stringify(error), secret);
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  assert.notInclude(stack, secret);
};

it.effect(
  "sends bearer auth with credentials omitted and returns descriptor",
  () => {
    const mock = makeFetch(() =>
      jsonResponse({ name: "opencode-bazook", version: "0.1.0" }),
    );
    return Effect.gen(function* () {
      const service = yield* ConnectorHttp;
      const descriptor = yield* service.describe();

      assert.deepStrictEqual(descriptor, {
        name: "opencode-bazook",
        version: "0.1.0",
      });
      assert.strictEqual(mock.requests.length, 1);
      const request = mock.requests.at(0);
      if (request === undefined) {
        throw new Error("Expected a recorded request");
      }
      assert.strictEqual(request.authorization, "Bearer " + token);
      assert.strictEqual(request.credentials, "omit");
      assert.include(request.url, "/connector");
    }).pipe(
      Effect.provide(
        layerConnectorHttp({
          baseUrl,
          token: Redacted.make(token),
          fetch: mock.fetch,
        }),
      ),
    );
  },
);

it.effect("omits Effect trace headers from connector requests", () => {
  const mock = makeFetch(() =>
    jsonResponse({ name: "opencode-bazook", version: "0.1.0" }),
  );
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    yield* service.describe();

    assert.strictEqual(mock.requests.length, 1);
    assert.isNull(mock.requests[0]?.b3 ?? null);
    assert.isNull(mock.requests[0]?.traceparent ?? null);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("keeps health public without authorization", () => {
  const mock = makeFetch(() => jsonResponse({ status: "ok" }));
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const health = yield* service.health();

    assert.deepStrictEqual(health, { status: "ok" });
    assert.strictEqual(mock.requests.length, 1);
    assert.isNull(mock.requests[0]?.authorization ?? null);
    assert.strictEqual(mock.requests[0]?.credentials, "omit");
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("preserves a typed 401 unauthorized error without retrying", () => {
  const mock = makeFetch(() => unauthorizedResponse());
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorUnauthorized);
    assert.strictEqual(error._tag, "ConnectorUnauthorized");
    assert.strictEqual(error.message, "Missing or invalid bearer token");
    assert.strictEqual(error.reason, "invalid_credential");
    assert.strictEqual(mock.requests.length, 1);
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect(
  "maps a wrong bearer token to unauthorized and never echoes it",
  () => {
    const wrongToken = "wrong-secret-token";
    const mock = makeFetch((request) =>
      request.authorization === "Bearer " + token
        ? jsonResponse({ name: "opencode-bazook", version: "0.1.0" })
        : unauthorizedResponse(),
    );
    return Effect.gen(function* () {
      const service = yield* ConnectorHttp;
      const error = yield* Effect.flip(service.describe());

      assert.instanceOf(error, ConnectorUnauthorized);
      assert.strictEqual(
        mock.requests[0]?.authorization,
        "Bearer " + wrongToken,
      );
      assertTokenNotLeaked(error, wrongToken);
      assertTokenNotLeaked(error, token);
    }).pipe(
      Effect.provide(
        layerConnectorHttp({
          baseUrl,
          token: Redacted.make(wrongToken),
          fetch: mock.fetch,
        }),
      ),
    );
  },
);

it.effect("maps a missing or empty bearer token to unauthorized", () => {
  const mock = makeFetch((request) =>
    request.authorization === "Bearer " + token
      ? jsonResponse({ name: "opencode-bazook", version: "0.1.0" })
      : unauthorizedResponse(),
  );
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorUnauthorized);
    assert.notStrictEqual(mock.requests[0]?.authorization, "Bearer " + token);
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(""),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("preserves a typed 403 forbidden error", () => {
  const mock = makeFetch(() => forbiddenResponse());
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorForbidden);
    assert.strictEqual(error._tag, "ConnectorForbidden");
    assert.strictEqual(error.reason, "origin_not_allowed");
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("maps a transport failure to ConnectorUnreachable", () => {
  const mock = makeFetch(() => Promise.reject(new TypeError("fetch failed")));
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorUnreachable);
    assert.strictEqual(error.message, "Connector is unreachable");
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.live("maps a stalled request to ConnectorTimeout", () => {
  const mock = makeFetch(
    (_request, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        );
      }),
  );
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorTimeout);
    assert.strictEqual(error.message, "Connector request timed out");
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
        timeout: Duration.millis(25),
      }),
    ),
  );
});

it.live("maps a fetch that ignores AbortSignal to ConnectorTimeout", () => {
  const mock = makeFetch(() => new Promise<Response>(() => {}));
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorTimeout);
    assert.strictEqual(error.message, "Connector request timed out");
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
        timeout: Duration.millis(25),
      }),
    ),
  );
});

it.live("bounds response body decoding with the same timeout", () => {
  const mock = makeFetch(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"name":'));
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
  );
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorTimeout);
    assert.strictEqual(error.message, "Connector request timed out");
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
        timeout: Duration.millis(25),
      }),
    ),
  );
});

it.effect("maps schema decode failures to ConnectorProtocolError", () => {
  const mock = makeFetch(() => jsonResponse({ name: 123, version: "0.1.0" }));
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorProtocolError);
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("maps malformed JSON responses to ConnectorProtocolError", () => {
  const mock = makeFetch(
    () =>
      new Response("not-json", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorProtocolError);
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("preserves a typed 400 invalid request error", () => {
  const mock = makeFetch(() => invalidRequestResponse());
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorInvalidRequest);
    assert.strictEqual(error._tag, "ConnectorInvalidRequest");
    assert.strictEqual(error.message, "Expected a valid request body");
    assert.strictEqual(error.kind, "Payload");
    assert.strictEqual(mock.requests.length, 1);
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("maps undeclared error statuses to ConnectorProtocolError", () => {
  const mock = makeFetch(() => new Response("boom", { status: 500 }));
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorProtocolError);
    assert.strictEqual(error.status, 500);
    assert.strictEqual(error.cause, "DecodeError");
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      layerConnectorHttp({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect(
  "reuses one connector client for identical credentials and invalidates it",
  () => {
    const mock = makeFetch(() =>
      jsonResponse({ name: "opencode-bazook", version: "0.1.0" }),
    );
    const options = {
      baseUrl,
      token: Redacted.make(token),
      fetch: mock.fetch,
    };
    return Effect.gen(function* () {
      const cache = yield* ConnectorHttpCache;
      const first = yield* cache.get(options);
      const second = yield* cache.get({
        ...options,
        token: Redacted.make(token),
      });
      assert.strictEqual(second, first);

      yield* first.describe();
      yield* second.describe();
      assert.strictEqual(mock.requests.length, 2);

      yield* cache.invalidate();
      const afterInvalidate = yield* cache.get(options);
      assert.notStrictEqual(afterInvalidate, first);
    }).pipe(Effect.provide(layerConnectorHttpCache));
  },
);

it.effect(
  "builds a new connector client when credentials or base URL change",
  () => {
    const mock = makeFetch(() =>
      jsonResponse({ name: "opencode-bazook", version: "0.1.0" }),
    );
    return Effect.gen(function* () {
      const cache = yield* ConnectorHttpCache;
      const first = yield* cache.get({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      });
      const newToken = yield* cache.get({
        baseUrl,
        token: Redacted.make("B".repeat(43)),
        fetch: mock.fetch,
      });
      assert.notStrictEqual(newToken, first);

      const newBaseUrl = yield* cache.get({
        baseUrl: "http://127.0.0.1:48457",
        token: Redacted.make("B".repeat(43)),
        fetch: mock.fetch,
      });
      assert.notStrictEqual(newBaseUrl, newToken);
    }).pipe(Effect.provide(layerConnectorHttpCache));
  },
);

it.effect(
  "maps malformed declared error bodies with status diagnostics",
  () => {
    const mock = makeFetch(() =>
      jsonResponse({ _tag: "ConnectorUnauthorized", message: "bad" }, 401),
    );
    return Effect.gen(function* () {
      const service = yield* ConnectorHttp;
      const error = yield* Effect.flip(service.describe());

      assert.instanceOf(error, ConnectorUnauthorized);
      assert.strictEqual(error.reason, "invalid_credential");
      assertTokenNotLeaked(error, token);
    }).pipe(
      Effect.provide(
        layerConnectorHttp({
          baseUrl,
          token: Redacted.make(token),
          fetch: mock.fetch,
        }),
      ),
    );
  },
);

it.effect(
  "probes health without credentials, authorization headers, or trace headers",
  () => {
    const mock = makeFetch(() => jsonResponse({ status: "ok" }));
    return Effect.gen(function* () {
      const health = yield* ConnectorHealth;
      const result = yield* health.probe({
        baseUrl,
        fetch: mock.fetch,
      });

      assert.deepStrictEqual(result, { status: "ok" });
      assert.strictEqual(mock.requests.length, 1);
      const request = mock.requests.at(0);
      if (request === undefined) {
        throw new Error("Expected a recorded request");
      }
      assert.include(request.url, "/health");
      assert.isNull(request.authorization);
      assert.strictEqual(request.credentials, "omit");
      assert.isNull(request.b3 ?? null);
      assert.isNull(request.traceparent ?? null);
    }).pipe(Effect.provide(layerConnectorHealth));
  },
);

it.effect(
  "replaces the cached health probe when the fetch implementation changes",
  () => {
    const first = makeFetch(() => jsonResponse({ status: "ok" }));
    const second = makeFetch(() => jsonResponse({ status: "ok" }));
    return Effect.gen(function* () {
      const health = yield* ConnectorHealth;
      yield* health.probe({ baseUrl, fetch: first.fetch });
      yield* health.probe({ baseUrl, fetch: second.fetch });

      assert.strictEqual(first.requests.length, 1);
      assert.strictEqual(second.requests.length, 1);
    }).pipe(Effect.provide(layerConnectorHealth));
  },
);

it.effect("maps health transport failures to ConnectorUnreachable", () => {
  const mock = makeFetch(() => Promise.reject(new TypeError("fetch failed")));
  return Effect.gen(function* () {
    const health = yield* ConnectorHealth;
    const error = yield* Effect.flip(
      health.probe({ baseUrl, fetch: mock.fetch }),
    );

    assert.instanceOf(error, ConnectorUnreachable);
    assert.strictEqual(error.message, "Connector is unreachable");
  }).pipe(Effect.provide(layerConnectorHealth));
});

it.live("maps stalled health probes to ConnectorTimeout", () => {
  const mock = makeFetch(() => new Promise<Response>(() => {}));
  return Effect.gen(function* () {
    const health = yield* ConnectorHealth;
    const error = yield* Effect.flip(
      health.probe({
        baseUrl,
        fetch: mock.fetch,
        timeout: Duration.millis(25),
      }),
    );

    assert.instanceOf(error, ConnectorTimeout);
    assert.strictEqual(error.message, "Connector request timed out");
  }).pipe(Effect.provide(layerConnectorHealth));
});

it.effect("maps invalid health responses to ConnectorProtocolError", () => {
  const mock = makeFetch(() => jsonResponse({ status: "degraded" }));
  return Effect.gen(function* () {
    const health = yield* ConnectorHealth;
    const error = yield* Effect.flip(
      health.probe({ baseUrl, fetch: mock.fetch }),
    );

    assert.instanceOf(error, ConnectorProtocolError);
  }).pipe(Effect.provide(layerConnectorHealth));
});
