import {
  ConnectorInternalError,
  ConnectorInvalidRequest,
  ConnectorSchemaError,
} from "@opencode-bazook/contracts";
import { Cause, Effect } from "effect";
import {
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
  UrlParams,
} from "effect/http";
import { HttpApiMiddleware } from "effect/http-api";
import { redactLogText } from "../redaction.ts";
import { redactLogCause } from "./logging.ts";

const ReasonLimit = 1024;

export const makeErrorRef = (): string =>
  `err_${crypto.randomUUID().slice(0, 8)}`;

export const truncateSchemaReason = (reason: string): string =>
  reason.length <= ReasonLimit
    ? reason
    : reason.slice(0, ReasonLimit) +
      `... (${reason.length - ReasonLimit} more chars)`;

const internalErrorMessage =
  "Server failed to handle the request. Check server logs for details.";

const responseEncodingErrorMessage =
  "Server failed to encode its response. Check server logs for details.";

/**
 * Replace only Effect's empty 500 response with a typed internal error and a
 * log-correlated ref. Declared errors, explicit responses, and unknown routes
 * keep their own responses.
 */
export const defectResponseLayer = HttpRouter.middleware(
  (effect) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const [response] = yield* HttpServerError.causeResponse(cause);
          if (response.status !== 500 || response.body._tag !== "Empty") {
            return yield* Effect.failCause(cause);
          }
          const request = yield* HttpServerRequest.HttpServerRequest;
          const ref = makeErrorRef();
          const url = UrlParams.redactUrl(
            request.url,
            yield* UrlParams.CurrentRedactedNames,
          );
          yield* Effect.logError("request failed", redactLogCause(cause)).pipe(
            Effect.annotateLogs({
              ref,
              route: redactLogText(`${request.method} ${url}`),
            }),
          );
          const body = yield* HttpServerResponse.schemaJson(
            ConnectorInternalError,
          )(
            new ConnectorInternalError({
              message: internalErrorMessage,
              ref,
            }),
            { status: 500 },
          ).pipe(Effect.orDie);
          // Fail with the response beside the original cause so Effect sends it
          // while the request's failure semantics remain intact.
          return yield* Effect.failCause(Cause.combine(cause, Cause.die(body)));
        }),
      ),
    ),
  { global: true },
);

/**
 * Convert request schema rejections into typed 400 errors with truncated
 * reasons, and response encoding failures into logged 500s without leaking
 * encoder details.
 */
export const schemaErrorLayer = HttpApiMiddleware.layerSchemaErrorTransform(
  ConnectorSchemaError,
  (error, context) => {
    const reason = truncateSchemaReason(error.cause.message);
    const logReason = redactLogText(reason);
    if (error.kind === "Body" || error.kind === "ResponseHeaders") {
      const ref = makeErrorRef();
      return Effect.logError("failed to encode response").pipe(
        Effect.annotateLogs({
          ref,
          kind: error.kind,
          endpoint: `${context.group.identifier}.${context.endpoint.identifier}`,
          route: `${context.endpoint.method} ${context.endpoint.path}`,
          reason: logReason,
        }),
        Effect.as(
          HttpServerResponse.jsonUnsafe(
            {
              _tag: "ConnectorInternalError",
              message: responseEncodingErrorMessage,
              ref,
            } satisfies typeof ConnectorInternalError.Encoded,
            { status: 500 },
          ),
        ),
      );
    }
    return Effect.logWarning("schema rejection").pipe(
      Effect.annotateLogs({ kind: error.kind, reason: logReason }),
      Effect.andThen(
        Effect.fail(
          new ConnectorInvalidRequest({ message: reason, kind: error.kind }),
        ),
      ),
    );
  },
);
