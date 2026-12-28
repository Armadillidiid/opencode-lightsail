export const readGlobal = (key: string): unknown => {
  try {
    return Reflect.get(globalThis, key);
  } catch {
    // Some browser globals throw on access (e.g. blocked sessionStorage).
    return undefined;
  }
};
