import { AtomRegistry } from "effect/reactivity";

export const appAtomRegistry = AtomRegistry.make();

if (import.meta.hot !== undefined) {
  import.meta.hot.dispose(() => {
    appAtomRegistry.dispose();
  });
}
