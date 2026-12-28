export const readGlobal = (key: string): unknown => {
  const value: unknown = Reflect.get(globalThis, key);
  return value;
};
