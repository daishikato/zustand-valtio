import type { StateCreator, StoreApi, StoreMutatorIdentifier } from 'zustand';
import {
  batch,
  isProxyObject,
  proxy,
  snapshot,
  subscribe,
  type Snapshot,
  type Unstable_Enhancer as Enhancer,
  type Unstable_ProxyState as ProxyState,
} from 'valtio/vanilla';
import { applyChanges, isProxyMap, isProxySet } from 'valtio/vanilla/utils';

type AnyFunction = (...args: never[]) => unknown;

type StoreWithProxy<T> = {
  getProxyState: () => T;
};

type Write<T, U> = Omit<T, keyof U> & U;

type WithWithProxy<S, A> = Write<S, StoreWithProxy<A>>;

declare module 'zustand/vanilla' {
  interface StoreMutators<S, A> {
    'zustand-valtio': WithWithProxy<S, A>;
  }
}

type WithProxy = <
  T extends object,
  Mps extends [StoreMutatorIdentifier, unknown][] = [],
  Mcs extends [StoreMutatorIdentifier, unknown][] = [],
>(
  initialObject: T,
) => StateCreator<Snapshot<T>, Mps, [['zustand-valtio', T], ...Mcs]>;

type WithProxyImpl = <T extends object>(
  initialObject: T,
) => StateCreator<Snapshot<T>, [], []>;

const patchObjectMethods = <T extends object>(
  proxyObject: T,
  fn: (obj: object, key: string, fn: AnyFunction) => void,
) => {
  if (isProxyMap(proxyObject) || isProxySet(proxyObject)) {
    // Not its own methods, which have to read the snapshot they are called on.
    (proxyObject as unknown as Set<unknown>).forEach((value) => {
      if (isProxyObject(value)) {
        patchObjectMethods(value as object, fn);
      }
    });
    return;
  }
  (Object.getOwnPropertyNames(proxyObject) as (keyof T)[]).forEach((key) => {
    const value = proxyObject[key];
    if (typeof value === 'function') {
      fn(proxyObject, key as string, value as AnyFunction);
    } else if (isProxyObject(value)) {
      patchObjectMethods(value as object, fn);
    }
  });
};

// Valtio holds a proxy in memory while it has a listener. A store never removes
// its own, so the first listener of a proxy is kept here instead.
const storeEnhancer: Enhancer = (blocks) => {
  let storeState: ProxyState | undefined;
  let storeListener: () => void;
  return {
    ...blocks,
    addListener: (buildingBlocks, state, listener, keys) => {
      if (storeState) {
        return blocks.addListener(buildingBlocks, state, listener, keys);
      }
      storeState = state;
      storeListener = listener;
      buildingBlocks.ensureVersion(buildingBlocks, state);
      return () => {};
    },
    visit: (buildingBlocks, state, version) => {
      if (state === storeState) {
        storeListener();
      }
      return blocks.visit(buildingBlocks, state, version);
    },
  };
};

const getChanges = <T>(state: T, prevState: T) =>
  Object.fromEntries(
    Object.entries(state as object).filter(
      ([key, value]) => !Object.is(value, prevState[key as keyof T]),
    ),
  );

const withProxyImpl: WithProxyImpl = (initialObject) => (set, get, api) => {
  const proxyState = proxy(initialObject, {
    unstable_enhancers: [storeEnhancer],
  });
  patchObjectMethods(proxyState, (obj, key, fn) => {
    Object.defineProperty(obj, key, {
      value: (...args: never[]) => batch(() => fn.apply(obj, args)),
    });
  });
  type State = Snapshot<typeof proxyState>;
  let latestState = snapshot(proxyState) as State;
  let updating = 0;
  const updateState = () => {
    latestState = snapshot(proxyState) as State;
    ++updating;
    try {
      set(latestState, true);
    } finally {
      --updating;
    }
  };
  // In a method, a batch or a callback, the proxy is ahead of the store.
  const isAhead = () => snapshot(proxyState) !== latestState;
  const catchUp = () => {
    if (isAhead()) {
      updateState();
    }
  };
  const store = api as StoreApi<State> & StoreWithProxy<typeof proxyState>;
  store.getProxyState = () => proxyState;
  const { getState, setState } = store;
  store.getState = () =>
    isAhead() ? (snapshot(proxyState) as State) : getState();
  store.setState = (...args: unknown[]) => {
    catchUp();
    const prevUpdating = updating;
    updating = 0;
    try {
      return (setState as (...args: unknown[]) => void)(...args);
    } finally {
      updating = prevUpdating;
      // The proxy may not have taken all of it, and the store follows the proxy.
      if (getState() !== latestState) {
        updateState();
      }
    }
  };
  subscribe(proxyState, catchUp);
  store.subscribe((state, prevState) => {
    if (!updating) {
      // A middleware starts from the store, which lacks the last writes then.
      const nextState = isAhead()
        ? Object.assign({}, snapshot(proxyState), getChanges(state, prevState))
        : state;
      // In a batch, so that an error of a listener is thrown from `setState`.
      batch(() => applyChanges(proxyState, nextState as typeof proxyState));
    }
  });
  return latestState;
};

/**
 * Creates the state of a store from an object that you can mutate. The state is
 * a read-only snapshot of a Valtio proxy, which `getProxyState()` returns.
 *
 * A method of the object works on the proxy, also if it is called without
 * `this`. The store is updated when the method returns.
 *
 * @example
 * import { create } from 'zustand';
 * import { withProxy } from 'zustand-valtio';
 *
 * const useCounterState = create(
 *   withProxy({
 *     count: 0,
 *     inc() {
 *       this.count++;
 *     },
 *   }),
 * );
 * useCounterState.getState().inc();
 * useCounterState.getProxyState().count++;
 */
export const withProxy = withProxyImpl as unknown as WithProxy;
