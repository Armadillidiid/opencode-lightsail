import type {
  DeploymentPasswordReveal,
  DeploymentPasswordRevealResponse,
} from "@opencode-bazook/contracts";
import { classifyConnectorFailure } from "@opencode-bazook/client-runtime/connector/failure";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { copyTextToClipboard } from "#/features/connector/clipboard.ts";
import {
  createPasswordRevealStore,
  passwordRevealAvailabilityKey,
  type PasswordRevealFailure,
  type PasswordRevealState,
  type PasswordRevealStore,
} from "../password-reveal.ts";

export type { PasswordRevealFailure } from "../password-reveal.ts";

export interface UsePasswordRevealOptions {
  readonly id: string;
  readonly reveal: DeploymentPasswordReveal;
  readonly onRevealPassword: (
    id: string,
  ) => Promise<DeploymentPasswordRevealResponse>;
}

export interface PasswordRevealController {
  readonly state: PasswordRevealState;
  readonly onReveal: () => void;
  readonly onCopy: () => void;
  readonly onHide: () => void;
}

export const describePasswordRevealFailure = (
  error: unknown,
): PasswordRevealFailure => {
  const failure = classifyConnectorFailure(error);
  return {
    message:
      failure.message.trim().length > 0
        ? failure.message
        : "Could not reveal password.",
    reason:
      failure.category === "password_reveal_unavailable"
        ? failure.reason
        : undefined,
  };
};

interface StoreEntry {
  readonly id: string;
  readonly store: PasswordRevealStore;
}

export function usePasswordReveal({
  id,
  reveal,
  onRevealPassword,
}: UsePasswordRevealOptions): PasswordRevealController {
  const [storeEntry, setStoreEntry] = useState<StoreEntry>(() => ({
    id,
    store: createPasswordRevealStore(reveal),
  }));
  let activeStore = storeEntry.store;
  if (storeEntry.id !== id) {
    activeStore = createPasswordRevealStore(reveal);
    setStoreEntry({ id, store: activeStore });
  }
  const store = activeStore;

  const state = useSyncExternalStore(
    store.subscribe,
    store.getState,
    store.getState,
  );

  const mountedRef = useRef(true);
  const currentStoreRef = useRef<PasswordRevealStore | null>(store);
  const revealRef = useRef(reveal);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    currentStoreRef.current = store;
    return () => {
      if (currentStoreRef.current === store) {
        currentStoreRef.current = null;
      }
    };
  }, [store]);

  useEffect(() => {
    revealRef.current = reveal;
  }, [reveal]);

  const availabilityKey = passwordRevealAvailabilityKey(reveal);
  useEffect(() => {
    store.dispatch({ type: "sync", reveal: revealRef.current });
  }, [store, availabilityKey]);

  const onReveal = useCallback(() => {
    const before = store.getState();
    const next = store.dispatch({ type: "begin" });
    if (next === before) {
      return;
    }
    void (async () => {
      try {
        const response = await onRevealPassword(id);
        if (!mountedRef.current || currentStoreRef.current !== store) {
          return;
        }
        store.dispatch({ type: "revealed", password: response.password });
      } catch (error) {
        if (!mountedRef.current || currentStoreRef.current !== store) {
          return;
        }
        store.dispatch({
          type: "failed",
          failure: describePasswordRevealFailure(error),
          canRetry: revealRef.current.available,
        });
      }
    })();
  }, [id, onRevealPassword, store]);

  const onCopy = useCallback(() => {
    const current = store.getState();
    if (current.kind !== "password") {
      return;
    }
    const password = current.password;
    void copyTextToClipboard(password).then((outcome) => {
      if (!mountedRef.current || currentStoreRef.current !== store) {
        return;
      }
      store.dispatch({ type: "copied", outcome });
    });
  }, [store]);

  const onHide = useCallback(() => {
    store.dispatch({ type: "hide" });
  }, [store]);

  return { state, onReveal, onCopy, onHide };
}
