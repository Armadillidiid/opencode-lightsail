export interface Deferred<A> {
  readonly promise: Promise<A>;
  readonly resolve: (value: A) => void;
  readonly reject: (reason: unknown) => void;
}

export const deferred = <A>(): Deferred<A> => {
  let resolve: (value: A) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<A>((settleResolve, settleReject) => {
    resolve = settleResolve;
    reject = settleReject;
  });
  return { promise, resolve, reject };
};
