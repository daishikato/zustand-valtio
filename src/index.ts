import type { StateCreator, StoreApi, StoreMutatorIdentifier } from 'zustand';
import {
  batch,
  isProxyObject,
  proxy,
  snapshot,
  subscribe,
  type Unstable_Enhancer as Enhancer,
  type Unstable_ProxyState as ProxyState,
} from 'valtio/vanilla';
import { applyChanges, isProxyMap, isProxySet } from 'valtio/vanilla/utils';

type AnyFunction = (...args: never[]) => unknown;

type DeepWritable<T> = T extends AnyFunction
  ? T
  : T extends object
    ? { -readonly [K in keyof T]: DeepWritable<T[K]> }
    : T;

// Not Valtio's Snapshot type, from which WithWithProxy can't infer a proxyMap.
type Snapshot<T> = T extends AnyFunction
  ? T
  : T extends object
    ? { readonly [K in keyof T]: Snapshot<T[K]> }
    : T;

type StoreWithProxy<T> = {
  getProxyState: () => T;
};

type Write<T, U> = Omit<T, keyof U> & U;

type WithWithProxy<S, _A> = S extends { getState: () => Snapshot<infer T> }
  ? Write<S, StoreWithProxy<DeepWritable<T>>>
  : never;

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
) => StateCreator<Snapshot<T>, Mps, [['zustand-valtio', never], ...Mcs]>;

type WithProxyImpl = <T extends object>(
  initialObject: T,
) => StateCreator<Snapshot<T>, [], []>;

const patchObjectMethods = <T extends object>(
  proxyObject: T,
  fn: (obj: object, key: string, fn: AnyFunction) => void,
) => {
  // Their own methods also read a snapshot.
  if (isProxyMap(proxyObject) || isProxySet(proxyObject)) {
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
  let updating = false;
  const updateState = () => {
    const state = snapshot(proxyState) as State;
    if (state === latestState) {
      return;
    }
    latestState = state;
    updating = true;
    try {
      set(state, true);
    } finally {
      updating = false;
    }
  };
  const store = api as StoreApi<State> & StoreWithProxy<typeof proxyState>;
  store.getProxyState = () => proxyState;
  // In a method, a batch or a callback, the proxy is ahead of the store.
  const { getState, setState } = store;
  store.getState = () => {
    const state = snapshot(proxyState) as State;
    return state === latestState ? getState() : state;
  };
  store.setState = (...args: unknown[]) => {
    const prevUpdating = updating;
    updateState();
    updating = false;
    try {
      return (setState as (...args: unknown[]) => void)(...args);
    } finally {
      updating = prevUpdating;
    }
  };
  subscribe(proxyState, updateState);
  store.subscribe(() => {
    if (!updating) {
      // In a batch, so that an error of a listener is thrown from `setState`.
      batch(() => applyChanges(proxyState, get() as typeof proxyState));
    }
  });
  return latestState;
};

export const withProxy = withProxyImpl as unknown as WithProxy;
