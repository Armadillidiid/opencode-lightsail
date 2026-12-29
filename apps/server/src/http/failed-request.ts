import {
  ConnectorInternalError,
  ConnectorInvalidRequest,
  ConnectorSchemaError,
} from "@opencode-bazook/contracts";
import { Cause, Context, Effect, Exit, Option, Ref } from "effect";
import {
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
  UrlParams,
} from "effect/http";
import { HttpApiError, HttpApiMiddleware } from "effect/http-api";
import { redactLogText } from "../redaction.ts";

const ReasonLimit = 1024;

export const makeErrorRef = (): string =>
  `err_${crypto.randomUUID().slice(0, 8)}`;

export const truncateSchemaReason = (reason: string): string =>
  reason.length <= ReasonLimit
    ? reason
    : reason.slice(0, ReasonLimit) +
      `... (${reason.length - ReasonLimit} more chars)`;

/**
 * Redact a Cause before logging it. Causes without credentials keep their
 * original structure; changed causes preserve the redacted rendered text.
 */
export const redactLogCause = <E>(cause: Cause.Cause<E>): Cause.Cause<E> => {
  if (cause.reasons.length === 0 || Cause.hasInterruptsOnly(cause)) {
    return cause;
  }
  const pretty = Cause.pretty(cause);
  const redacted = redactLogText(pretty);
  return redacted === pretty ? cause : Cause.die(new Error(redacted));
};

const internalErrorMessage =
  "Server failed to handle the request. Check server logs for details.";

const responseEncodingErrorMessage =
  "Server failed to encode its response. Check server logs for details.";

type SchemaErrorKind = HttpApiError.HttpApiSchemaError["kind"];

type FailureDetail =
  | {
      readonly _tag: "defect";
      readonly ref: string;
      readonly cause: Cause.Cause<unknown>;
    }
  | {
      readonly _tag: "response_encoding";
      readonly ref: string;
      readonly schemaKind: SchemaErrorKind;
      readonly endpoint: string;
      readonly route: string;
      readonly reason: string;
    }
  | {
      readonly _tag: "schema_rejection";
      readonly schemaKind: SchemaErrorKind;
      readonly reason: string;
    };

interface FailureRecorder {
  readonly record: (detail: FailureDetail) => Effect.Effect<void>;
}

const noopRecorder: FailureRecorder = {
  record: () => Effect.void,
};

const FailureRecorderRef = Context.Reference<FailureRecorder>(
  "opencode-bazook/http/FailureRecorder",
  { defaultValue: () => noopRecorder },
);

export interface ConnectorMiddleware {
  <E, R>(
    httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ): Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    R | HttpServerRequest.HttpServerRequest
  >;
}

export const composeMiddleware =
  (
    outer: ConnectorMiddleware,
    inner: ConnectorMiddleware,
  ): ConnectorMiddleware =>
  <E, R>(
    httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ): Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    R | HttpServerRequest.HttpServerRequest
  > =>
    outer(inner(httpApp));

/**
 * Convert request schema rejections into typed 400 errors with truncated
 * reasons, and response encoding failures into typed 500s without leaking
 * encoder details. Details are recorded for the request failure reporter.
 */
export const schemaErrorLayer = HttpApiMiddleware.layerSchemaErrorTransform(
  ConnectorSchemaError,
  (error, context) =>
    Effect.gen(function* () {
      const recorder = yield* FailureRecorderRef;
      const reason = truncateSchemaReason(error.cause.message);
      const logReason = redactLogText(reason);
      if (error.kind === "Body" || error.kind === "ResponseHeaders") {
        const ref = makeErrorRef();
        yield* recorder.record({
          _tag: "response_encoding",
          ref,
          schemaKind: error.kind,
          endpoint: `${context.group.identifier}.${context.endpoint.identifier}`,
          route: `${context.endpoint.method} ${context.endpoint.path}`,
          reason: logReason,
        });
        return HttpServerResponse.jsonUnsafe(
          {
            _tag: "ConnectorInternalError",
            message: responseEncodingErrorMessage,
            ref,
          } satisfies typeof ConnectorInternalError.Encoded,
          { status: 500 },
        );
      }
      yield* recorder.record({
        _tag: "schema_rejection",
        schemaKind: error.kind,
        reason: logReason,
      });
      return yield* Effect.fail(
        new ConnectorInvalidRequest({ message: reason, kind: error.kind }),
      );
    }),
);

const logFailure = (
  request: HttpServerRequest.HttpServerRequest,
  response: HttpServerResponse.HttpServerResponse,
  detail: Option.Option<FailureDetail>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (response.status < 400) {
      return;
    }
    const url = redactLogText(
      UrlParams.redactUrl(request.url, yield* UrlParams.CurrentRedactedNames),
    );
    const baseAnnotations = {
      "http.method": request.method,
      "http.url": url,
      "http.status": response.status,
    };
    const recorded = Option.getOrUndefined(detail);
    if (recorded === undefined) {
      yield* Effect.logError("request failed").pipe(
        Effect.annotateLogs(baseAnnotations),
      );
      return;
    }
    switch (recorded._tag) {
      case "defect":
        yield* Effect.logError(
          "request failed",
          redactLogCause(recorded.cause),
        ).pipe(
          Effect.annotateLogs({
            ...baseAnnotations,
            ref: recorded.ref,
            route: `${request.method} ${url}`,
          }),
        );
        return;
      case "response_encoding":
        yield* Effect.logError("failed to encode response").pipe(
          Effect.annotateLogs({
            ...baseAnnotations,
            ref: recorded.ref,
            kind: recorded.schemaKind,
            endpoint: recorded.endpoint,
            route: recorded.route,
            reason: recorded.reason,
          }),
        );
        return;
      case "schema_rejection":
        yield* Effect.logError("schema rejection").pipe(
          Effect.annotateLogs({
            ...baseAnnotations,
            kind: recorded.schemaKind,
            reason: recorded.reason,
          }),
        );
        return;
    }
  });

/**
 * Report failed requests once, correlate defect 500s with a ref, and preserve
 * declared errors, explicit responses, and unknown routes.
 */
export const failedRequestMiddleware = <E, R>(
  httpApp: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  R | HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const details = yield* Ref.make<Option.Option<FailureDetail>>(
      Option.none(),
    );
    const recorder: FailureRecorder = {
      record: (detail) =>
        Ref.update(details, (current) =>
          Option.isNone(current) ? Option.some(detail) : current,
        ),
    };
    const exit = yield* Effect.exit(
      Effect.provideService(httpApp, FailureRecorderRef, recorder),
    );

    if (Exit.isSuccess(exit)) {
      const response = exit.value;
      if (response.status >= 400) {
        const detail = yield* Ref.get(details);
        yield* logFailure(request, response, detail);
      }
      return response;
    }

    const cause = exit.cause;
    const [response] = yield* HttpServerError.causeResponse(cause);
    if (response.status === 500 && response.body._tag === "Empty") {
      const ref = makeErrorRef();
      const detail: FailureDetail = { _tag: "defect", ref, cause };
      const body = yield* HttpServerResponse.schemaJson(ConnectorInternalError)(
        new ConnectorInternalError({
          message: internalErrorMessage,
          ref,
        }),
        { status: 500 },
      ).pipe(Effect.orDie);
      yield* logFailure(request, body, Option.some(detail));
      // Fail with the response beside the original cause so Effect sends it
      // while the request's failure semantics remain intact.
      return yield* Effect.failCause(Cause.combine(cause, Cause.die(body)));
    }
    if (response.status >= 400) {
      const detail = yield* Ref.get(details);
      yield* logFailure(request, response, detail);
    }
    return yield* Effect.failCause(cause);
  });

export const failedRequestLayer = HttpRouter.middleware(
  failedRequestMiddleware,
  { global: true },
);
