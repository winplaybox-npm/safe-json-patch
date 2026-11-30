# safe-json-patch

[![CI](https://github.com/winplaybox-npm/safe-json-patch/actions/workflows/ci.yml/badge.svg)](https://github.com/winplaybox-npm/safe-json-patch/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/safe-json-patch.svg)](https://www.npmjs.com/package/safe-json-patch)

Immutable, validated JSON Patch for TypeScript. Supports the RFC 6902 operations `add`, `remove`, `replace` and `test` with RFC 6901 JSON Pointers. Never mutates input, rejects prototype-pollution paths, enforces limits and returns typed errors. Zero dependencies, works in browsers and Node.

## Install

```sh
npm install safe-json-patch
```

## Usage

```ts
import { applyPatch } from 'safe-json-patch';

const before = { user: { name: 'Ada', tags: ['admin'] }, version: 1 };

const result = applyPatch(before, [
  { op: 'test', path: '/version', value: 1 },
  { op: 'replace', path: '/user/name', value: 'Ada Lovelace' },
  { op: 'add', path: '/user/tags/-', value: 'math' },
  { op: 'replace', path: '/version', value: 2 },
]);

if (result.ok) {
  result.value; // { user: { name: 'Ada Lovelace', tags: ['admin', 'math'] }, version: 2 }
  before;       // unchanged
} else {
  result.error.code;  // 'test-failed' | 'path-not-found' | ...
  result.error.index; // failing operation
  result.error.path;  // its JSON Pointer
}
```

`applyPatchOrThrow` throws the `PatchError` instead. `validatePatch(patch)` checks shape, paths and values without a document.

## Semantics

- **All-or-nothing.** Operations apply in order to a working copy; any failure returns an error and the input is untouched.
- **Immutable with structural sharing.** Only containers on changed paths are copied; untouched subtrees are shared with the input (do not mutate the result if you still use the input). Values from the patch are deep-copied, so the result never aliases the patch.
- **Objects:** `add` creates or overwrites a member; `remove`/`replace` require the member to exist. Missing parents are an error (`path-not-found`); parents are never created implicitly.
- **Arrays:** indices are `0` or positive integers without leading zeros. `add` accepts `0..length` and `-` (append) and inserts; `remove`/`replace` accept `0..length-1`. Out of range is `index-out-of-bounds`.
- **Root (`""`):** `add`/`replace` replace the whole document, `test` compares it, `remove` is rejected.
- **`test`:** structural JSON equality; object key order is ignored, array order and types matter (`1` is not `"1"`).
- **Values** must be JSON: plain objects, arrays, strings, finite numbers, booleans, `null`. `undefined`, `NaN`, `Date`, class instances and functions are `invalid-value`.
- `move` and `copy` are **not** supported and are rejected as `invalid-operation`. This package therefore does not claim full RFC 6902 compliance.

## Security

- Path tokens `__proto__`, `prototype` and `constructor` are rejected by default (`unsafe-path`), as are those keys inside values (e.g. from `JSON.parse`). Objects are written with `Object.defineProperty`, so even with `allowUnsafeKeys: true` the `__proto__` setter is never invoked.
- Limits: `maxOperations` (default 1000) and `maxDepth` (default 64, applies to path depth and value nesting).
- Error messages contain the operation index and path, never document or patch values.

## Options

```ts
applyPatch(doc, patch, { maxOperations: 1000, maxDepth: 64, allowUnsafeKeys: false });
```

## Complexity

Each operation copies the containers along its path: O(depth × container size) for the path plus O(size of the inserted value) for the deep copy. A patch of `n` operations is O(n) times that. `test` is O(size of the compared values).

## Other exports

`parsePointer`, `formatPointer`, `jsonEqual`, `PatchError`, `UNSAFE_KEYS` and the `JsonValue` / `PatchOperation` types.

## License

MIT
