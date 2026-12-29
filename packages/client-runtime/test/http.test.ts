import { assert, it } from "@effect/vitest";
import { Duration, Effect, Redacted } from "effect";
import type {
  DeploymentSnapshot,
  DeploymentSummary,
} from "@opencode-bazook/contracts";
import {
  ConnectorConflict,
  ConnectorForbidden,
  ConnectorInvalidRequest,
  ConnectorNotFound,
  ConnectorPasswordRevealUnavailable,
  ConnectorProtocolError,
  ConnectorTimeout,
  ConnectorUnauthorized,
  ConnectorUnreachable,
  classifyConnectorFailure,
} from "../src/connector/failure.ts";
import {
  ConnectorHealth,
  layerConnectorHealth,
} from "../src/connector/health.ts";
import {
  ConnectorHttpCache,
  layerConnectorHttpCache,
} from "../src/connector/http-cache.ts";
import { ConnectorHttp } from "../src/connector/http.ts";

const token = "A".repeat(43);
const baseUrl = "http://127.0.0.1:48456";

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly body: string | null;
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
    const bodyInit = init?.body;
    const body =
      typeof bodyInit === "string"
        ? bodyInit
        : bodyInit instanceof Uint8Array
          ? new TextDecoder().decode(bodyInit)
          : null;
    const request: RecordedRequest = {
      url:
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url,
      method: init?.method ?? "GET",
      body,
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
        ConnectorHttp.layer({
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
      ConnectorHttp.layer({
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
    const failure = classifyConnectorFailure(error);
    assert.strictEqual(failure.category, "unauthorized");
    if (failure.category !== "unauthorized") {
      throw new Error("Expected unauthorized failure");
    }
    assert.strictEqual(failure.reason, "invalid_credential");
    assert.strictEqual(mock.requests.length, 1);
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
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
        ConnectorHttp.layer({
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
      ConnectorHttp.layer({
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
    const failure = classifyConnectorFailure(error);
    assert.strictEqual(failure.category, "forbidden");
    if (failure.category !== "forbidden") {
      throw new Error("Expected forbidden failure");
    }
    assert.strictEqual(failure.reason, "origin_not_allowed");
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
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
    assert.strictEqual(classifyConnectorFailure(error).category, "unreachable");
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("maps an invalid base URL to ConnectorProtocolError", () => {
  const mock = makeFetch(() =>
    jsonResponse({ name: "opencode-bazook", version: "0.1.0" }),
  );
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.describe());

    assert.instanceOf(error, ConnectorProtocolError);
    assert.strictEqual(error.message, "Connector URL is invalid");
    const failure = classifyConnectorFailure(error);
    assert.strictEqual(failure.category, "protocol");
    if (failure.category !== "protocol") {
      throw new Error("Expected protocol failure");
    }
    assert.strictEqual(failure.message, "Connector URL is invalid");
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl: "http://exa mple",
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
    assert.strictEqual(classifyConnectorFailure(error).category, "timeout");
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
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
      ConnectorHttp.layer({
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
      ConnectorHttp.layer({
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
    assert.strictEqual(classifyConnectorFailure(error).category, "protocol");
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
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
      ConnectorHttp.layer({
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
    const failure = classifyConnectorFailure(error);
    assert.strictEqual(failure.category, "invalid_request");
    if (failure.category !== "invalid_request") {
      throw new Error("Expected invalid_request failure");
    }
    assert.strictEqual(failure.kind, "Payload");
    assert.strictEqual(mock.requests.length, 1);
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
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
    const failure = classifyConnectorFailure(error);
    assert.strictEqual(failure.category, "protocol");
    if (failure.category !== "protocol") {
      throw new Error("Expected protocol failure");
    }
    assert.strictEqual(failure.status, 500);
    assertTokenNotLeaked(error, token);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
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
        ConnectorHttp.layer({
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

const identity = {
  profile: null,
  account: "123456789012",
  arn: "arn:aws:iam::123456789012:user/operator",
  defaultRegion: "us-east-1",
};

const queuedSnapshot: DeploymentSnapshot = {
  id: "123e4567-e89b-12d3-a456-426614174000",
  stackId: "OpenCodeBazook-123e4567-e89b-12d3-a456-426614174000",
  status: "queued",
  phase: "queued",
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  lastSeq: 0,
  truncated: false,
  events: [],
  passwordReveal: { available: false, reason: "not_succeeded" },
  deletion: {
    state: "none",
    startedAt: null,
    finishedAt: null,
  },
};

const queuedSummary: DeploymentSummary = {
  id: "123e4567-e89b-12d3-a456-426614174000",
  stackId: "OpenCodeBazook-123e4567-e89b-12d3-a456-426614174000",
  status: "queued",
  phase: "queued",
  createdAt: "2026-01-01T00:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  lastSeq: 0,
  truncated: false,
  deletion: {
    state: "none",
    startedAt: null,
    finishedAt: null,
  },
};

it.effect("reads AWS identity with bearer auth", () => {
  const mock = makeFetch(() => jsonResponse(identity));
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const result = yield* service.awsIdentity();

    assert.deepStrictEqual(result, identity);
    assert.strictEqual(mock.requests.length, 1);
    assert.include(mock.requests[0]?.url ?? "", "/aws/identity");
    assert.strictEqual(mock.requests[0]?.method, "GET");
    assert.strictEqual(mock.requests[0]?.authorization, "Bearer " + token);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect(
  "creates one deployment with the credential-free request payload",
  () => {
    const mock = makeFetch(() => jsonResponse({ id: "dep-1" }, 202));
    return Effect.gen(function* () {
      const service = yield* ConnectorHttp;
      const created = yield* service.createDeployment({
        instanceType: "t3.medium",
        exposure: "caddy",
        tlsMode: "http",
      });

      assert.deepStrictEqual(created, { id: "dep-1" });
      assert.strictEqual(mock.requests.length, 1);
      const request = mock.requests.at(0);
      if (request === undefined) {
        throw new Error("Expected a recorded request");
      }
      assert.strictEqual(request.method, "POST");
      assert.include(request.url, "/deployments");
      assert.strictEqual(request.authorization, "Bearer " + token);
      const body = request.body ?? "";
      assert.include(body, '"instanceType":"t3.medium"');
      assert.include(body, '"exposure":"caddy"');
      assert.include(body, '"tlsMode":"http"');
      assert.notInclude(body, "stackId");
      for (const forbidden of [
        "opencodeVersion",
        "bucketName",
        "backupRetentionDays",
        "hostname",
        "region",
        "password",
        "token",
      ]) {
        assert.notInclude(body, forbidden);
      }
    }).pipe(
      Effect.provide(
        ConnectorHttp.layer({
          baseUrl,
          token: Redacted.make(token),
          fetch: mock.fetch,
        }),
      ),
    );
  },
);

it.effect("fetches a deployment snapshot with an afterSeq cursor", () => {
  const mock = makeFetch(() => jsonResponse(queuedSnapshot));
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const snapshot = yield* service.getDeployment("dep-1", { afterSeq: 0 });

    assert.deepStrictEqual(snapshot, queuedSnapshot);
    assert.strictEqual(mock.requests.length, 1);
    const request = mock.requests.at(0);
    if (request === undefined) {
      throw new Error("Expected a recorded request");
    }
    assert.strictEqual(request.method, "GET");
    assert.include(request.url, "/deployments/dep-1");
    assert.include(request.url, "afterSeq=0");
    assert.strictEqual(request.authorization, "Bearer " + token);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("lists deployments", () => {
  const mock = makeFetch(() => jsonResponse([queuedSummary]));
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const summaries = yield* service.listDeployments();

    assert.deepStrictEqual(summaries, [queuedSummary]);
    assert.strictEqual(mock.requests.length, 1);
    assert.include(mock.requests[0]?.url ?? "", "/deployments");
    assert.strictEqual(mock.requests[0]?.method, "GET");
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("reveals a deployment password once with bearer auth", () => {
  const mock = makeFetch(
    () =>
      new Response(JSON.stringify({ password: "generated-password-value" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
      }),
  );
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const revealed = yield* service.revealDeploymentPassword("dep-1");

    assert.deepStrictEqual(revealed, {
      password: "generated-password-value",
    });
    assert.strictEqual(mock.requests.length, 1);
    const request = mock.requests.at(0);
    if (request === undefined) {
      throw new Error("Expected a recorded request");
    }
    assert.strictEqual(request.method, "POST");
    assert.include(request.url, "/deployments/dep-1/password/reveal");
    assert.strictEqual(request.authorization, "Bearer " + token);
    assert.isNull(request.body);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect(
  "preserves typed reveal unavailable errors with a typed reason",
  () => {
    const mock = makeFetch(() =>
      jsonResponse(
        {
          _tag: "ConnectorPasswordRevealUnavailable",
          message: "Password reveal is no longer available",
          reason: "already_revealed",
        },
        409,
      ),
    );
    return Effect.gen(function* () {
      const service = yield* ConnectorHttp;
      const error = yield* Effect.flip(
        service.revealDeploymentPassword("dep-1"),
      );
      assert.instanceOf(error, ConnectorPasswordRevealUnavailable);
      assert.strictEqual(error.reason, "already_revealed");
      assert.strictEqual(
        error.message,
        "Password reveal is no longer available",
      );
      const failure = classifyConnectorFailure(error);
      assert.strictEqual(failure.category, "password_reveal_unavailable");
      if (failure.category !== "password_reveal_unavailable") {
        throw new Error("Expected password_reveal_unavailable failure");
      }
      assert.strictEqual(failure.reason, "already_revealed");
    }).pipe(
      Effect.provide(
        ConnectorHttp.layer({
          baseUrl,
          token: Redacted.make(token),
          fetch: mock.fetch,
        }),
      ),
    );
  },
);

it.effect("preserves typed conflict and not-found contract errors", () => {
  const mock = makeFetch((request) => {
    if (request.method === "POST") {
      return jsonResponse(
        {
          _tag: "ConnectorConflict",
          message: "Deployment is already active",
          kind: "active_operation",
        },
        409,
      );
    }
    return jsonResponse(
      {
        _tag: "ConnectorNotFound",
        message: "Deployment not found",
        kind: "deployment",
      },
      404,
    );
  });
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const conflict = yield* Effect.flip(
      service.createDeployment({
        instanceType: "t3.medium",
        exposure: "caddy",
        tlsMode: "http",
      }),
    );
    assert.instanceOf(conflict, ConnectorConflict);
    assert.strictEqual(conflict.message, "Deployment is already active");
    assert.strictEqual(conflict.kind, "active_operation");
    const conflictFailure = classifyConnectorFailure(conflict);
    assert.strictEqual(conflictFailure.category, "conflict");
    if (conflictFailure.category !== "conflict") {
      throw new Error("Expected conflict failure");
    }
    assert.strictEqual(conflictFailure.kind, "active_operation");

    const missing = yield* Effect.flip(service.getDeployment("missing"));
    assert.instanceOf(missing, ConnectorNotFound);
    assert.strictEqual(missing.message, "Deployment not found");
    assert.strictEqual(missing.kind, "deployment");
    const missingFailure = classifyConnectorFailure(missing);
    assert.strictEqual(missingFailure.category, "not_found");
    if (missingFailure.category !== "not_found") {
      throw new Error("Expected not_found failure");
    }
    assert.strictEqual(missingFailure.kind, "deployment");
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("maps undeclared status failures to typed contract errors", () => {
  const mock = makeFetch((request) => {
    if (request.method === "POST") {
      return new Response("busy", { status: 409 });
    }
    return new Response("missing", { status: 404 });
  });
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const conflict = yield* Effect.flip(
      service.createDeployment({
        instanceType: "t3.medium",
        exposure: "caddy",
        tlsMode: "http",
      }),
    );
    assert.instanceOf(conflict, ConnectorConflict);
    const conflictFailure = classifyConnectorFailure(conflict);
    assert.strictEqual(conflictFailure.category, "conflict");
    if (conflictFailure.category !== "conflict") {
      throw new Error("Expected conflict failure");
    }
    assert.isUndefined(conflictFailure.kind);
    assert.strictEqual(
      conflictFailure.message,
      "Connector reported a conflict",
    );

    const missing = yield* Effect.flip(service.getDeployment("missing"));
    assert.instanceOf(missing, ConnectorNotFound);
    const missingFailure = classifyConnectorFailure(missing);
    assert.strictEqual(missingFailure.category, "not_found");
    if (missingFailure.category !== "not_found") {
      throw new Error("Expected not_found failure");
    }
    assert.isUndefined(missingFailure.kind);

    const reveal = yield* Effect.flip(
      service.revealDeploymentPassword("dep-1"),
    );
    assert.instanceOf(reveal, ConnectorConflict);
    const revealFailure = classifyConnectorFailure(reveal);
    assert.strictEqual(revealFailure.category, "conflict");
    if (revealFailure.category !== "conflict") {
      throw new Error("Expected generic conflict failure");
    }
    assert.isUndefined(revealFailure.kind);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("deletes a deployment asynchronously with bearer auth", () => {
  const deletingSnapshot: DeploymentSnapshot = {
    id: queuedSnapshot.id,
    stackId: queuedSnapshot.stackId,
    status: "succeeded",
    phase: "finalizing",
    createdAt: queuedSnapshot.createdAt,
    startedAt: queuedSnapshot.startedAt,
    finishedAt: queuedSnapshot.finishedAt,
    lastSeq: queuedSnapshot.lastSeq,
    truncated: queuedSnapshot.truncated,
    events: queuedSnapshot.events,
    passwordReveal: queuedSnapshot.passwordReveal,
    deletion: {
      state: "deleting",
      startedAt: "2026-01-01T00:00:03.000Z",
      finishedAt: null,
    },
  };
  const mock = makeFetch(() => jsonResponse(deletingSnapshot, 202));
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const snapshot = yield* service.deleteDeployment("dep-1");

    assert.deepStrictEqual(snapshot, deletingSnapshot);
    assert.strictEqual(mock.requests.length, 1);
    const request = mock.requests.at(0);
    if (request === undefined) {
      throw new Error("Expected a recorded request");
    }
    assert.strictEqual(request.method, "DELETE");
    assert.include(request.url, "/deployments/dep-1");
    assert.strictEqual(request.authorization, "Bearer " + token);
    assert.isNull(request.body);
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect("preserves typed deletion conflicts", () => {
  const mock = makeFetch(() =>
    jsonResponse(
      {
        _tag: "ConnectorConflict",
        message: "A deployment is already queued or running",
        kind: "active_operation",
      },
      409,
    ),
  );
  return Effect.gen(function* () {
    const service = yield* ConnectorHttp;
    const error = yield* Effect.flip(service.deleteDeployment("dep-1"));
    assert.instanceOf(error, ConnectorConflict);
    assert.strictEqual(error.kind, "active_operation");
  }).pipe(
    Effect.provide(
      ConnectorHttp.layer({
        baseUrl,
        token: Redacted.make(token),
        fetch: mock.fetch,
      }),
    ),
  );
});

it.effect(
  "classifies a typed 409 conflict across the wire with its kind",
  () => {
    const mock = makeFetch(() =>
      jsonResponse(
        {
          _tag: "ConnectorConflict",
          message: "A deletion is already in progress",
          kind: "deletion_in_progress",
        },
        409,
      ),
    );
    return Effect.gen(function* () {
      const service = yield* ConnectorHttp;
      const error = yield* Effect.flip(service.deleteDeployment("dep-1"));

      assert.instanceOf(error, ConnectorConflict);
      const failure = classifyConnectorFailure(error);
      assert.strictEqual(failure.category, "conflict");
      if (failure.category !== "conflict") {
        throw new Error("Expected conflict failure");
      }
      assert.strictEqual(failure.kind, "deletion_in_progress");
      assert.strictEqual(failure.message, "A deletion is already in progress");
    }).pipe(
      Effect.provide(
        ConnectorHttp.layer({
          baseUrl,
          token: Redacted.make(token),
          fetch: mock.fetch,
        }),
      ),
    );
  },
);

it.effect(
  "classifies a typed 409 password reveal failure across the wire with its reason",
  () => {
    const mock = makeFetch(() =>
      jsonResponse(
        {
          _tag: "ConnectorPasswordRevealUnavailable",
          message: "Operator lacks password permission",
          reason: "permission_denied",
        },
        409,
      ),
    );
    return Effect.gen(function* () {
      const service = yield* ConnectorHttp;
      const error = yield* Effect.flip(
        service.revealDeploymentPassword("dep-1"),
      );

      assert.instanceOf(error, ConnectorPasswordRevealUnavailable);
      const failure = classifyConnectorFailure(error);
      assert.strictEqual(failure.category, "password_reveal_unavailable");
      if (failure.category !== "password_reveal_unavailable") {
        throw new Error("Expected password_reveal_unavailable failure");
      }
      assert.strictEqual(failure.reason, "permission_denied");
      assert.strictEqual(failure.message, "Operator lacks password permission");
    }).pipe(
      Effect.provide(
        ConnectorHttp.layer({
          baseUrl,
          token: Redacted.make(token),
          fetch: mock.fetch,
        }),
      ),
    );
  },
);
