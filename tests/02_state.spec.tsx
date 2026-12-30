/// <reference lib="es2021.weakref" />

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { batch, proxy, subscribe } from 'valtio/vanilla';
import { proxyMap, proxySet, subscribeKey } from 'valtio/vanilla/utils';
import { create, createStore } from 'zustand';
import type { StateCreator } from 'zustand';
import { persist } from 'zustand/middleware';
import { useShallow } from 'zustand/react/shallow';
import { withProxy } from 'zustand-valtio';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

describe('writes to the proxy', () => {
  it('should update the store at each write', () => {
    const store = createStore(withProxy({ count: 0, nested: { count: 0 } }));
    const listener = vi.fn();
    store.subscribe(listener);
    store.getProxyState().count++;
    expect(store.getState().count).toBe(1);
    store.getProxyState().nested.count++;
    expect(store.getState().nested.count).toBe(1);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('should update the store of a proxy that has other subscribers', () => {
    const store = createStore(withProxy({ count: 0 }));
    const listener = vi.fn();
    store.subscribe(listener);
    const callback = vi.fn();
    const unsubscribe = subscribe(store.getProxyState(), callback);
    store.getProxyState().count++;
    unsubscribe();
    store.getProxyState().count++;
    expect(listener).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('should update the store once for a method', () => {
    const store = createStore(
      withProxy({
        a: {
          count: 0,
          inc() {
            this.count++;
          },
        },
        b: {
          count: 0,
          inc() {
            this.count++;
          },
        },
        incBoth() {
          this.a.inc();
          this.b.inc();
          return this.a.count + this.b.count;
        },
      }),
    );
    const listener = vi.fn();
    store.subscribe(listener);
    const { incBoth } = store.getState();
    expect(incBoth()).toBe(2);
    expect(store.getState()).toMatchObject({
      a: { count: 1 },
      b: { count: 1 },
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('should update the store for a method that throws', () => {
    const store = createStore(
      withProxy({
        count: 0,
        inc() {
          this.count++;
          throw new Error('failed');
        },
      }),
    );
    expect(() => store.getState().inc()).toThrow('failed');
    expect(store.getState().count).toBe(1);
  });

  it('should update the store once for a batch', () => {
    const store = createStore(withProxy({ a: 0, b: 0 }));
    const listener = vi.fn();
    store.subscribe(listener);
    batch(() => {
      store.getProxyState().a++;
      store.getProxyState().b++;
    });
    expect(store.getState()).toEqual({ a: 1, b: 1 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('should update the store of an object that already has a proxy', () => {
    const initialObject = { count: 0 };
    const state = proxy(initialObject);
    const store = createStore(withProxy(initialObject));
    state.count++;
    expect(store.getState().count).toBe(1);
  });

  it('should bind only the methods of the state', () => {
    const key = Object.freeze({ method() {} });
    const store = createStore(withProxy({ map: proxyMap([[key, 1]]) }));
    expect(store.getState().map.get(key)).toBe(1);
  });

  it('should not run getters at first', () => {
    const store = createStore(
      withProxy({
        user: null as { name: string } | null,
        get name() {
          return this.user!.name;
        },
      }),
    );
    store.getProxyState().user = { name: 'a' };
    expect(store.getState().name).toBe('a');
  });

  it('should bind the methods of the objects in a collection', () => {
    const createItem = () => ({
      count: 0,
      inc() {
        this.count++;
      },
    });
    const store = createStore(
      withProxy({
        map: proxyMap([['a', createItem()]]),
        set: proxySet([createItem()]),
      }),
    );
    const { map, set } = store.getState();
    map.get('a')!.inc();
    set.forEach((item) => item.inc());
    expect(store.getState().map.get('a')!.count).toBe(1);
    expect([...store.getState().set][0]!.count).toBe(1);
  });
});

describe('setState', () => {
  it('should write to the objects in the proxy', () => {
    const store = createStore(
      withProxy({ count: 0, nested: { a: 0, b: 0 }, other: 0 }),
    );
    const { nested } = store.getProxyState();
    const states: unknown[] = [];
    store.subscribe((state) => states.push(state));
    const nextState = { count: 1, nested: { a: 1, b: 1 }, other: 0 };
    store.setState({ count: 1, nested: { a: 1, b: 1 } });
    states.forEach((state) => expect(state).toEqual(nextState));
    expect(store.getProxyState()).toEqual(nextState);
    expect(store.getProxyState().nested).toBe(nested);
    nested.a = 2;
    expect(store.getState().nested.a).toBe(2);
  });

  it('should go back to the initial state', () => {
    const store = createStore(
      withProxy({
        items: [{ done: false }],
        selected: { id: 1 } as { id: number } | null,
      }),
    );
    store.getProxyState().items[0]!.done = true;
    store.getProxyState().items.push({ done: true });
    store.getProxyState().selected = null;
    store.setState(store.getInitialState(), true);
    expect(store.getState()).toEqual({
      items: [{ done: false }],
      selected: { id: 1 },
    });
    store.getProxyState().selected!.id = 2;
    expect(store.getState().selected).toEqual({ id: 2 });
    expect(store.getInitialState().selected).toEqual({ id: 1 });
  });

  it('should copy an object of the state', () => {
    const store = createStore(
      withProxy({
        items: [{ count: 0 }],
        selected: null as { count: number } | null,
      }),
    );
    store.setState({ selected: store.getState().items[0]! });
    store.getProxyState().selected!.count++;
    expect(store.getState()).toEqual({
      items: [{ count: 0 }],
      selected: { count: 1 },
    });
  });

  it('should replace a value that is not proxied', () => {
    const store = createStore(withProxy({ date: new Date(0) }));
    store.setState({ date: new Date(1) });
    expect(store.getProxyState()).toEqual({ date: new Date(1) });
    expect(store.getState()).toEqual({ date: new Date(1) });
  });

  it('should keep getters', () => {
    const store = createStore(
      withProxy({
        count: 1,
        get double(): number {
          return this.count * 2;
        },
      }),
    );
    store.setState({ count: 2 });
    expect(store.getState().double).toBe(4);
    store.getProxyState().count = 3;
    expect(store.getState().double).toBe(6);
  });

  it('should not set or remove a property that has a getter', () => {
    const store = createStore(
      withProxy({
        count: 1,
        get double(): number {
          return this.count * 2;
        },
        set double(value) {
          this.count = value / 2;
        },
      }),
    );
    const listener = vi.fn();
    store.subscribe(({ double }) => listener(double));
    store.setState({ double: 10 });
    expect(listener).not.toHaveBeenCalledWith(10);
    expect(store.getState()).toEqual({ count: 1, double: 2 });
    expect(store.getProxyState()).toEqual({ count: 1, double: 2 });
    store.setState({ count: 1 } as { count: number; double: number }, true);
    expect(store.getState()).toEqual({ count: 1, double: 2 });
    expect(store.getProxyState()).toEqual({ count: 1, double: 2 });
  });

  it('should keep an inherited getter', () => {
    class Counter {
      count = 1;
      get double() {
        return this.count * 2;
      }
    }
    const store = createStore(withProxy(new Counter()));
    store.setState({ double: 10 });
    expect(store.getState().double).toBe(2);
    store.setState({ count: 1 });
    expect(store.getState().double).toBe(2);
  });

  it('should change nothing for a state that the proxy cannot take', () => {
    const store = createStore(
      withProxy({ count: 0, map: proxyMap([['a', 1]]) }),
    );
    store.getProxyState().count++;
    store.getProxyState().map.set('b', 2);
    const state = store.getState();
    expect(() => store.setState(store.getInitialState(), true)).toThrow(
      'cannot apply a snapshot of a proxyMap',
    );
    expect(store.getState()).toBe(state);
    expect(store.getProxyState().count).toBe(1);
  });

  it('should delete the keys that a replaced state lacks', () => {
    const store = createStore(
      withProxy({ a: 0, b: 0 } as { a: number; b?: number }),
    );
    store.setState({ a: 1 }, true);
    expect(store.getProxyState()).toEqual({ a: 1 });
    store.getProxyState().a++;
    expect(store.getState()).toEqual({ a: 2 });
  });

  it('should replace an array', () => {
    const store = createStore(withProxy([1, 2, 3]));
    store.setState([4], true);
    expect(store.getState()).toEqual([4]);
    expect(store.getProxyState()).toEqual([4]);
  });

  it('should notify once if nothing changes', () => {
    const store = createStore(withProxy({ count: 0 }));
    const listener = vi.fn();
    store.subscribe(listener);
    store.setState({ count: 0 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('should make persist write only for a change', () => {
    const storage = {
      getItem: () => null,
      setItem: vi.fn(),
      removeItem: () => {},
    };
    const store = createStore(
      persist(withProxy({ count: 0 }), { name: 'count', storage }),
    );
    expect(storage.setItem).not.toHaveBeenCalled();
    store.getProxyState().count++;
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it('should take the state that persist restores', () => {
    const storage = {
      getItem: () => ({ state: { count: 1, items: [{ count: 1 }] } }),
      setItem: vi.fn(),
      removeItem: () => {},
    };
    const store = createStore(
      persist(
        withProxy({
          count: 0,
          items: [] as { count: number }[],
          inc() {
            this.count++;
            this.items.forEach((item) => item.count++);
          },
        }),
        { name: 'count', storage },
      ),
    );
    store.getState().inc();
    const nextState = { count: 2, items: [{ count: 2 }] };
    expect(store.getState()).toMatchObject(nextState);
    expect(storage.setItem).toHaveBeenLastCalledWith('count', {
      state: expect.objectContaining(nextState),
      version: 0,
    });
  });
});

describe('while the proxy is ahead of the store', () => {
  it('should give the current state in a listener', () => {
    const user = createStore(withProxy({ name: 'a' }));
    const cart = createStore(
      withProxy({
        items: [1, 2],
        removeFirst() {
          this.items.shift();
        },
      }),
    );
    const lengths: number[] = [];
    user.subscribe(() => {
      cart.getState().removeFirst();
      lengths.push(cart.getState().items.length);
      cart.getState().removeFirst();
      lengths.push(cart.getState().items.length);
    });
    user.getProxyState().name = 'b';
    expect(lengths).toEqual([1, 0]);
  });

  it('should set a value that the method changed back', () => {
    const store = createStore(
      withProxy({
        loading: false,
        load() {
          this.loading = true;
          store.setState({ loading: false });
        },
      }),
    );
    store.getState().load();
    expect(store.getState().loading).toBe(false);
    expect(store.getProxyState().loading).toBe(false);
  });

  it('should keep the writes of a method', () => {
    const store = createStore(
      withProxy({
        a: 0,
        b: 0,
        update() {
          this.a++;
          store.setState({ b: 1 });
        },
      }),
    );
    store.getState().update();
    expect(store.getState()).toMatchObject({ a: 1, b: 1 });
    expect(store.getProxyState()).toMatchObject({ a: 1, b: 1 });
  });

  it('should keep the write that a callback of valtio is called for', () => {
    const store = createStore(withProxy({ count: 0, double: 0 }));
    subscribeKey(store.getProxyState(), 'count', (count) => {
      store.setState({ double: count * 2 });
    });
    store.getProxyState().count = 1;
    expect(store.getState()).toEqual({ count: 1, double: 2 });
    expect(store.getProxyState()).toEqual({ count: 1, double: 2 });
  });

  it('should keep the write of a listener that setState calls first', () => {
    const store = createStore(
      withProxy({
        count: 0,
        seen: 0,
        note: '',
        inc() {
          this.count++;
          store.setState({ note: 'inc' });
        },
      }),
    );
    const unsubscribe = store.subscribe(({ count }) => {
      unsubscribe();
      store.getProxyState().seen = count;
    });
    store.getState().inc();
    expect(store.getState()).toMatchObject({ count: 1, seen: 1, note: 'inc' });
  });

  it('should keep the writes to another store in a listener', () => {
    const user = createStore(withProxy({ name: 'a' }));
    const cart = createStore(
      withProxy({
        items: [1],
        note: 'a',
        clear() {
          this.items = [];
        },
      }),
    );
    user.subscribe(() => {
      cart.getState().clear();
      cart.setState({ note: '' });
    });
    user.getProxyState().name = 'b';
    expect(cart.getState()).toMatchObject({ items: [], note: '' });
    expect(cart.getProxyState()).toMatchObject({ items: [], note: '' });
  });
});

describe('persist.rehydrate', () => {
  it('should not restore a property that has a getter', () => {
    const store = createStore(
      persist(
        withProxy({
          count: 1,
          get text() {
            return `new ${this.count}`;
          },
        }),
        {
          name: 'store',
          storage: {
            getItem: () => ({ state: { count: 1, text: 'old 1' } }),
            setItem: () => {},
            removeItem: () => {},
          },
        },
      ),
    );
    expect(store.getState()).toEqual({ count: 1, text: 'new 1' });
  });

  it('should write to the proxy after a listener throws', () => {
    const store = createStore(
      persist(withProxy({ a: 0, b: 0 }), {
        name: 'store',
        storage: {
          getItem: () => ({ state: { a: 1, b: 1 } }),
          setItem: () => {},
          removeItem: () => {},
        },
        skipHydration: true,
      }),
    );
    const unsubscribe = store.subscribe(() => {
      throw new Error('failed');
    });
    expect(() => batch(() => store.getProxyState().a++)).toThrow(
      'subscribe callback failed',
    );
    unsubscribe();
    store.persist.rehydrate();
    expect(store.getProxyState()).toEqual({ a: 1, b: 1 });
  });
});

describe('setState in and after a listener', () => {
  it('should write to the proxy in a listener', () => {
    const store = createStore(withProxy({ a: 0, b: 0 }));
    store.subscribe(({ a, b }) => {
      if (a !== b) {
        store.setState({ b: a });
      }
    });
    store.getProxyState().a = 1;
    expect(store.getProxyState()).toEqual({ a: 1, b: 1 });
  });

  it('should write to the proxy after a listener throws', () => {
    const store = createStore(
      withProxy({
        a: 0,
        b: 0,
        inc() {
          this.a++;
        },
      }),
    );
    const unsubscribe = store.subscribe(() => {
      throw new Error('failed');
    });
    expect(() => store.getState().inc()).toThrow('subscribe callback failed');
    expect(() => store.setState({ b: 1 })).toThrow('subscribe callback failed');
    unsubscribe();
    store.setState({ b: 2 });
    expect(store.getProxyState()).toMatchObject({ a: 1, b: 2 });
  });
});

describe('middleware', () => {
  it('should not get its own changes back', () => {
    type State = { count: number; double: number; version?: number };
    const initialObject: State = { count: 0, double: 0 };
    const initializer = withProxy(
      initialObject,
    ) as unknown as StateCreator<State>;
    let version = 0;
    const store = createStore<State>((set, get, api) =>
      initializer(
        (state) => {
          set(state);
          set({ version: ++version });
        },
        get,
        api,
      ),
    );
    store.subscribe(({ count, double }) => {
      if (double !== count * 2) {
        store.setState({ double: count * 2 });
      }
    });
    const proxyState = proxy(initialObject);
    proxyState.count++;
    expect(store.getState()).toEqual({ count: 1, double: 2, version });
    expect(proxyState).toEqual({ count: 1, double: 2 });
  });
});

describe('proxyMap and proxySet', () => {
  it('should be read from the state', () => {
    const store = createStore(
      withProxy({
        map: proxyMap([['a', { count: 0 }]]),
        set: proxySet([1]),
        get count(): number | undefined {
          return this.map.get('a')?.count;
        },
      }),
    );
    const prevState = store.getState();
    store.getProxyState().map.get('a')!.count++;
    store.getProxyState().set.add(2);
    expect(prevState.map.get('a')).toEqual({ count: 0 });
    expect(prevState.set.has(2)).toBe(false);
    expect(prevState.count).toBe(0);
    expect(store.getState().map.get('a')).toEqual({ count: 1 });
    expect(store.getState().set.has(2)).toBe(true);
    expect(store.getState().count).toBe(1);
  });

  it('should be read-only in the state', () => {
    const store = createStore(
      withProxy({ map: proxyMap([['a', 1]]), set: proxySet([1]) }),
    );
    const { map, set } = store.getState();
    // @ts-expect-error a snapshot has no methods that write
    expect(() => map.set('a', 2)).toThrow('mutations on a snapshot');
    // @ts-expect-error a snapshot has no methods that write
    expect(() => set.add(2)).toThrow('mutations on a snapshot');
  });
});

describe('React', () => {
  it('should re-render for a getter that creates an array with useShallow', () => {
    const useStore = create(
      withProxy({
        items: [{ name: 'a', done: false }],
        get names(): string[] {
          return this.items.map((item) => item.name);
        },
      }),
    );
    const renderFn = vi.fn();
    const Names = () => {
      const names = useStore(useShallow((state) => state.names));
      renderFn();
      return <div>{names.join()}</div>;
    };
    render(<Names />);
    expect(screen.getByText('a')).toBeInTheDocument();
    act(() => {
      useStore.getProxyState().items[0]!.done = true;
    });
    expect(renderFn).toHaveBeenCalledTimes(1);
    act(() => {
      useStore.getProxyState().items.push({ name: 'b', done: false });
    });
    expect(screen.getByText('a,b')).toBeInTheDocument();
  });
});

describe('memory', () => {
  // One collection isn't guaranteed to reclaim an object.
  const collectUntil = async (isDone: () => boolean) => {
    for (let i = 0; i < 10 && !isDone(); i++) {
      await new Promise((resolve) => setTimeout(resolve));
      gc();
    }
  };

  const createUnusedStore = () => {
    const store = createStore(
      withProxy({
        nested: {
          count: 0,
          inc() {
            this.count++;
          },
        },
      }),
    );
    const unsubscribe = subscribe(store.getProxyState(), () => {});
    store.getState().nested.inc();
    unsubscribe();
    return new WeakRef(store.getProxyState());
  };

  it('should not keep an unused store', async () => {
    const ref = createUnusedStore();
    await collectUntil(() => !ref.deref());
    expect(ref.deref()).toBe(undefined);
  });

  it('should keep a store while one of its methods is in use', async () => {
    const listener = vi.fn();
    const createInc = () => {
      const store = createStore(
        withProxy({
          nested: {
            count: 0,
            inc() {
              this.count++;
            },
          },
        }),
      );
      store.subscribe(listener);
      return store.getState().nested.inc;
    };
    const inc = createInc();
    // It is collected with a store that nothing refers to.
    const ref = createUnusedStore();
    await collectUntil(() => !ref.deref());
    inc();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
