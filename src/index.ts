import type { StateCreator, StoreApi, StoreMutatorIdentifier } from 'zustand';
import {
  batch,
  isProxyObject,
  proxy,
  snapshot,
  subscribe,
} from 'valtio/vanilla';
import type {
  Snapshot,
  Unstable_Enhancer as Enhancer,
  Unstable_ProxyState as ProxyState,
} from 'valtio/vanilla';
import { applyChanges, isProxyMap, isProxySet } from 'valtio/vanilla/utils';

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

const patchObjectMethods = (proxyObject: object) => {
  if (isProxyMap(proxyObject) || isProxySet(proxyObject)) {
    // Not its own methods, which have to read the snapshot they are called on.
    (proxyObject as Set<unknown>).forEach((value) => {
      if (isProxyObject(value)) {
        patchObjectMethods(value as object);
      }
    });
    return;
  }
  Object.entries(Object.getOwnPropertyDescriptors(proxyObject)).forEach(
    ([key, { value }]) => {
      if (typeof value === 'function') {
        Object.defineProperty(proxyObject, key, {
          value: (...args: unknown[]) =>
            batch(() => value.apply(proxyObject, args)),
        });
      } else if (isProxyObject(value)) {
        patchObjectMethods(value);
      }
    },
  );
};

// Valtio holds a proxy in memory while it has a listener. A store never removes
// its own, which is the first one, so it is kept here instead.
const storeEnhancer: Enhancer = (blocks) => {
  let hasStoreListener = false;
  // Weak, because an object of the state can live longer than the store.
  const storeListeners = new WeakMap<ProxyState, () => void>();
  return {
    ...blocks,
    addListener: (buildingBlocks, state, listener, keys) => {
      if (hasStoreListener) {
        return blocks.addListener(buildingBlocks, state, listener, keys);
      }
      hasStoreListener = true;
      storeListeners.set(state, listener);
      return () => {};
    },
    visit: (buildingBlocks, state, version) => {
      storeListeners.get(state)?.();
      return blocks.visit(buildingBlocks, state, version);
    },
  };
};

const isShallowEqual = <T>(a: T, b: T) => {
  const keys = Object.keys(a as object) as (keyof T)[];
  return (
    a === b ||
    (keys.length === Object.keys(b as object).length &&
      keys.every((key) => Object.is(a[key], b[key])))
  );
};

const withProxyImpl: WithProxyImpl = (initialObject) => (set, get, api) => {
  const proxyState = proxy(initialObject, {
    unstable_enhancers: [storeEnhancer],
  });
  patchObjectMethods(proxyState);
  type State = Snapshot<typeof proxyState>;
  let latestState = snapshot(proxyState);
  let updating = 0;
  const updateState = () => {
    latestState = snapshot(proxyState);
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
    while (isAhead()) {
      updateState();
    }
  };
  const store = api as StoreApi<State> & StoreWithProxy<typeof proxyState>;
  store.getProxyState = () => proxyState;
  const { getState, setState } = store;
  store.getState = () => (isAhead() ? snapshot(proxyState) : getState());
  store.setState = (...args: unknown[]) => {
    catchUp();
    const prevUpdating = updating;
    updating = 0;
    try {
      return (setState as (...args: unknown[]) => void)(...args);
    } finally {
      updating = prevUpdating;
    }
  };
  subscribe(proxyState, catchUp);
  store.subscribe((nextState) => {
    if (updating) {
      return;
    }
    try {
      // In a batch, so that an error of a listener is thrown from `setState`.
      batch(() => applyChanges(proxyState, nextState));
    } finally {
      // The proxy may have refused a part of it, and the store follows the proxy.
      if (!isShallowEqual(getState(), snapshot(proxyState))) {
        updateState();
      }
    }
  });
  return latestState;
};

/**
 * Creates the state of a store from an object that you can mutate. The state is
 * a read-only snapshot of a Valtio proxy, which `getProxyState()` returns.
 *
 * The methods of the object and its nested plain objects are bound to the
 * proxy, except those of an object marked with `ref`.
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
