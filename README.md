# zustand-valtio

[![CI](https://img.shields.io/github/actions/workflow/status/zustandjs/zustand-valtio/ci.yml?branch=main)](https://github.com/zustandjs/zustand-valtio/actions?query=workflow%3ACI)
[![npm](https://img.shields.io/npm/v/zustand-valtio)](https://www.npmjs.com/package/zustand-valtio)
[![size](https://img.shields.io/bundlephobia/minzip/zustand-valtio)](https://bundlephobia.com/result?p=zustand-valtio)
[![discord](https://img.shields.io/discord/627656437971288081)](https://discord.gg/MrQdmzd)

A sweet combination of Zustand and Valtio

## Install

The version to install depends on your version of Valtio:

| Valtio   | zustand-valtio | Install                                           |
| -------- | -------------- | ------------------------------------------------- |
| v3       | 0.5            | `npm install zustand zustand-valtio valtio`       |
| v2 or v1 | 0.4            | `npm install zustand zustand-valtio@0.4 valtio@2` |

This README is for 0.5, which is ESM only as Valtio v3 is. For 0.4, see [its README](https://github.com/zustandjs/zustand-valtio/blob/v0.4.1/README.md). To move from 0.4 to 0.5, see the [release notes](https://github.com/zustandjs/zustand-valtio/releases/tag/v0.5.0).

## Usage

```jsx
import { create } from 'zustand';
import { withProxy } from 'zustand-valtio';

const useCounterState = create(
  withProxy({
    count: 0,
    inc() {
      this.count++;
    },
  }),
);

const Counter = () => {
  const count = useCounterState((state) => state.count);
  const inc = useCounterState((state) => state.inc);
  // Or this works too
  // const inc = () => ++useCounterState.getProxyState().count;
  return (
    <>
      <div>Count: {count}</div>
      <button type="button" onClick={inc}>
        +1
      </button>
    </>
  );
};
```

## Notes

### Several changes at once

A method updates the store once, when it returns. For several changes outside a method, or after an `await` in an async method, use `batch` from Valtio:

```js
import { batch } from 'valtio';

batch(() => {
  const state = useCounterState.getProxyState();
  state.count = 10;
  state.inc();
});
```

The listeners of the store run after that, but `getState()` always gives the current state.

With the `persist` middleware, don't call `rehydrate()` in a method, a `batch` or a listener, because changes can get lost. Call it after that.

### Getters

A getter runs each time it's read. If it creates an array or an object, select it with `useShallow`. Otherwise, React throws "Maximum update depth exceeded".

```jsx
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { withProxy } from 'zustand-valtio';

const useTodoState = create(
  withProxy({
    todos: [{ id: 1, done: false }],
    get remaining() {
      return this.todos.filter((todo) => !todo.done);
    },
  }),
);

const Remaining = () => {
  const remaining = useTodoState(useShallow((state) => state.remaining));
  return <div>{remaining.length}</div>;
};
```

- `useShallow` compares only the items, so it doesn't help if the getter creates those too, as `map` can. Then select `todos`, and compute the result in the component with `useMemo`.
- A getter should read the state through `this`, and not call a method of the state. A method works on the proxy, so the getter would get the current state even for an old one.
- `setState` neither changes nor removes a property that has a getter, even if it has a setter too. Write to `getProxyState()` instead.

### Objects from the state

The state that `useTodoState` and `getState()` return is a Valtio snapshot, which is read-only, also a `proxyMap` or a `proxySet` in it. An object of it can't be assigned to the proxy. Assign its id, or a copy:

```js
import { deepClone } from 'valtio/utils';

const useTodoState = create(
  withProxy({
    todos: [{ id: 1, done: false }],
    selectedId: null,
    draft: null,
    // `todo` comes from the state
    select(todo) {
      this.selectedId = todo.id;
    },
    edit(todo) {
      this.draft = deepClone(todo);
    },
  }),
);
```

A method isn't bound to the proxy if it's from a class or a `ref` object, or if its object was added later. If it writes, call it on the object in the proxy.

`setState` merges plain objects and arrays into those of the proxy, or copies them:

- `getState()` never has the same object that you set. So a listener that sets an object again if it isn't the same one repeats that until "Maximum call stack size exceeded" is thrown, and so do two stores that set each other's object like that. Compare the contents instead.
- The methods of a copied object still work on the original one. Change a list of objects that have methods in the proxy instead.
- It can't copy a `proxyMap` or a `proxySet` of the state, and throws an error. So `setState(getInitialState(), true)` throws after one has changed, and so does filtering a list if its objects have one. Do that in the proxy instead, in a method.
- It skips what is read-only, such as the properties of a frozen object that is in the state.

### One object for each store

If you create a store per request or per component, create its object there too. Stores of the same object, or of an object that already has a proxy, share their state, and Valtio keeps them in memory. Any other store can be freed when nothing refers to it, so keep a reference to it as long as its listeners should run.

## But, why?

Zustand has `immer` middleware to update state mutably.
Valtio has the same capability. Isn't the combination sweet?

## Examples

The [examples](examples) folder contains working examples.
You can run one of them with

```bash
PORT=8080 pnpm run examples:01_counter
```

and open <http://localhost:8080> in your web browser.

You can also try them directly:
[01](https://stackblitz.com/github/zustandjs/zustand-valtio/tree/main/examples/01_counter)
[02](https://stackblitz.com/github/zustandjs/zustand-valtio/tree/main/examples/02_methods)
[03](https://stackblitz.com/github/zustandjs/zustand-valtio/tree/main/examples/03_middleware)
[04](https://stackblitz.com/github/zustandjs/zustand-valtio/tree/main/examples/04_slices)

## Tweets

- https://twitter.com/dai_shi/status/1772063521771270343
- https://twitter.com/dai_shi/status/1772464889635684619
- https://x.com/dai_shi/status/1811982890202464399
