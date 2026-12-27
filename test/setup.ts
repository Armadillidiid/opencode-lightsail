// Node 24 still marks module.stripTypeScriptTypes as experimental and emits an
// ExperimentalWarning on first use during synthesis tests. Ignore only that
// exact expected warning so test output stays clean without hiding other
// warnings or actual errors.
const EXPECTED_STRIP_WARNING =
  "stripTypeScriptTypes is an experimental feature and might change at any time";

const originalEmitWarning = process.emitWarning.bind(process);

Reflect.set(
  process,
  "emitWarning",
  (warning: string | Error, ...args: unknown[]): void => {
    const message = typeof warning === "string" ? warning : warning.message;
    if (message === EXPECTED_STRIP_WARNING) return;
    Reflect.apply(originalEmitWarning, process, [warning, ...args]);
  },
);
