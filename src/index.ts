import { PatchError } from './errors.js';
import { UNSAFE_KEYS, parsePointer } from './pointer.js';

export { PatchError, type PatchErrorCode } from './errors.js';
export { formatPointer, parsePointer, UNSAFE_KEYS } from './pointer.js';

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type PatchOperation =
  | { op: 'add'; path: string; value: JsonValue }
  | { op: 'remove'; path: string }
  | { op: 'replace'; path: string; value: JsonValue }
  | { op: 'test'; path: string; value: JsonValue };

export interface PatchOptions {
  /** Maximum number of operations. Default 1000. */
  maxOperations?: number;
  /** Maximum path depth and maximum nesting depth of values. Default 64. */
  maxDepth?: number;
  /** Allow `__proto__`, `prototype` and `constructor` as keys. Default false. */
  allowUnsafeKeys?: boolean;
}

export type PatchResult<T = JsonValue> = { ok: true; value: T } | { ok: false; error: PatchError };

const OPS = new Set(['add', 'remove', 'replace', 'test']);
type Container = JsonValue[] | { [key: string]: JsonValue };

const isObject = (v: unknown): v is { [key: string]: JsonValue } =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function own(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Defines a property without ever invoking the `__proto__` setter. */
function put(obj: { [key: string]: JsonValue }, key: string, value: JsonValue): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

function cloneJson(value: unknown, depth: number, ctx: Ctx, index: number, path: string): JsonValue {
  if (depth > ctx.maxDepth) throw new PatchError('limit-exceeded', `value nesting exceeds maxDepth ${ctx.maxDepth}`, index, path);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new PatchError('invalid-value', 'numbers must be finite', index, path);
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => cloneJson(v, depth + 1, ctx, index, path));
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) throw new PatchError('invalid-value', 'only plain objects, arrays and JSON primitives are allowed', index, path);
    const out: { [key: string]: JsonValue } = {};
    for (const key of Object.keys(value)) {
      if (!ctx.allowUnsafeKeys && UNSAFE_KEYS.has(key)) throw new PatchError('unsafe-path', `value contains unsafe key "${key}"`, index, path);
      put(out, key, cloneJson((value as Record<string, unknown>)[key], depth + 1, ctx, index, path));
    }
    return out;
  }
  throw new PatchError('invalid-value', `unsupported value type "${typeof value}"`, index, path);
}

/** Structural JSON equality: object key order is ignored, array order is not. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => jsonEqual(v, b[i]));
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => own(b, k) && jsonEqual(a[k], b[k]));
  }
  return false;
}

interface Ctx {
  maxDepth: number;
  allowUnsafeKeys: boolean;
}

function arrayIndex(token: string, length: number, allowEnd: boolean, index: number, path: string): number {
  if (allowEnd && token === '-') return length;
  if (!/^(0|[1-9]\d*)$/.test(token)) throw new PatchError('invalid-path', 'array index must be a non-negative integer without leading zeros', index, path);
  const i = Number(token);
  const max = allowEnd ? length : length - 1;
  if (i > max) throw new PatchError('index-out-of-bounds', `array index ${i} is out of bounds (length ${length})`, index, path);
  return i;
}

function shallowCopy(c: Container): Container {
  if (Array.isArray(c)) return c.slice();
  const out: { [key: string]: JsonValue } = {};
  for (const k of Object.keys(c)) put(out, k, c[k] as JsonValue);
  return out;
}

/** Copy-on-write update of `doc` at `tokens`; untouched branches are shared with the input. */
function update(doc: JsonValue, tokens: string[], i: number, op: PatchOperation, value: JsonValue | undefined, index: number, ctx: Ctx): JsonValue {
  if (!Array.isArray(doc) && !isObject(doc)) throw new PatchError('path-not-found', 'parent is not an object or array', index, op.path);
  const token = tokens[i] as string;
  const last = i === tokens.length - 1;
  const copy = shallowCopy(doc);

  if (Array.isArray(copy)) {
    if (last) {
      const at = arrayIndex(token, copy.length, op.op === 'add', index, op.path);
      if (op.op === 'add') copy.splice(at, 0, value as JsonValue);
      else if (op.op === 'remove') copy.splice(at, 1);
      else copy[at] = value as JsonValue;
      return copy;
    }
    const at = arrayIndex(token, copy.length, false, index, op.path);
    copy[at] = update(copy[at] as JsonValue, tokens, i + 1, op, value, index, ctx);
    return copy;
  }

  if (last) {
    if (op.op === 'add') put(copy, token, value as JsonValue);
    else {
      if (!own(copy, token)) throw new PatchError('path-not-found', `member "${token}" does not exist`, index, op.path);
      if (op.op === 'remove') delete copy[token];
      else put(copy, token, value as JsonValue);
    }
    return copy;
  }
  if (!own(copy, token)) throw new PatchError('path-not-found', `member "${token}" does not exist`, index, op.path);
  put(copy, token, update(copy[token] as JsonValue, tokens, i + 1, op, value, index, ctx));
  return copy;
}

function get(doc: JsonValue, tokens: string[], index: number, path: string): JsonValue {
  let cur: JsonValue = doc;
  for (const token of tokens) {
    if (Array.isArray(cur)) cur = cur[arrayIndex(token, cur.length, false, index, path)] as JsonValue;
    else if (isObject(cur) && own(cur, token)) cur = cur[token] as JsonValue;
    else throw new PatchError('path-not-found', 'path does not exist', index, path);
  }
  return cur;
}

function validate(raw: unknown, index: number, ctx: Ctx): { op: PatchOperation; tokens: string[] } {
  if (!isObject(raw)) throw new PatchError('invalid-operation', 'operation must be an object', index);
  const { op, path } = raw as { op?: unknown; path?: unknown };
  if (typeof op !== 'string' || !OPS.has(op)) throw new PatchError('invalid-operation', 'op must be one of add, remove, replace, test', index);
  if (typeof path !== 'string') throw new PatchError('invalid-path', 'path must be a string', index);
  const tokens = parsePointer(path, index);
  if (tokens.length > ctx.maxDepth) throw new PatchError('limit-exceeded', `path depth exceeds maxDepth ${ctx.maxDepth}`, index, path);
  if (!ctx.allowUnsafeKeys) {
    const bad = tokens.find((t) => UNSAFE_KEYS.has(t));
    if (bad !== undefined) throw new PatchError('unsafe-path', `unsafe key "${bad}" in path`, index, path);
  }
  if (op !== 'remove' && !own(raw, 'value')) throw new PatchError('invalid-operation', `"${op}" requires a value`, index, path);
  return { op: raw as unknown as PatchOperation, tokens };
}

/**
 * Apply a JSON Patch without mutating `document`. All-or-nothing: on any failure the input is untouched
 * and a typed error is returned. Unchanged subtrees of the result are shared with the input.
 */
export function applyPatch<T = JsonValue>(document: unknown, patch: readonly unknown[], options: PatchOptions = {}): PatchResult<T> {
  const ctx: Ctx = { maxDepth: options.maxDepth ?? 64, allowUnsafeKeys: options.allowUnsafeKeys ?? false };
  const maxOperations = options.maxOperations ?? 1000;
  try {
    if (!Array.isArray(patch)) throw new PatchError('invalid-patch', 'patch must be an array of operations');
    if (patch.length > maxOperations) throw new PatchError('limit-exceeded', `patch has ${patch.length} operations (max ${maxOperations})`);
    const ops = patch.map((raw, i) => validate(raw, i, ctx));
    const values = ops.map(({ op }, i) => (op.op === 'remove' ? undefined : cloneJson(op.value, 0, ctx, i, op.path)));

    let doc = document as JsonValue;
    ops.forEach(({ op, tokens }, i) => {
      const value = values[i];
      if (op.op === 'test') {
        if (!jsonEqual(get(doc, tokens, i, op.path), value)) throw new PatchError('test-failed', 'value does not match', i, op.path);
        return;
      }
      if (tokens.length === 0) {
        if (op.op === 'remove') throw new PatchError('invalid-path', 'cannot remove the document root', i, op.path);
        doc = value as JsonValue;
        return;
      }
      doc = update(doc, tokens, 0, op, value, i, ctx);
    });
    return { ok: true, value: doc as T };
  } catch (error) {
    if (error instanceof PatchError) return { ok: false, error };
    throw error;
  }
}

/** Like applyPatch but throws PatchError on failure. */
export function applyPatchOrThrow<T = JsonValue>(document: unknown, patch: readonly unknown[], options?: PatchOptions): T {
  const r = applyPatch<T>(document, patch, options);
  if (!r.ok) throw r.error;
  return r.value;
}

/** Validate a patch's shape, paths and values without applying it. */
export function validatePatch(patch: readonly unknown[], options: PatchOptions = {}): PatchError | undefined {
  const ctx: Ctx = { maxDepth: options.maxDepth ?? 64, allowUnsafeKeys: options.allowUnsafeKeys ?? false };
  try {
    if (!Array.isArray(patch)) throw new PatchError('invalid-patch', 'patch must be an array of operations');
    if (patch.length > (options.maxOperations ?? 1000)) throw new PatchError('limit-exceeded', `patch has ${patch.length} operations (max ${options.maxOperations ?? 1000})`);
    patch.forEach((raw, i) => {
      const { op } = validate(raw, i, ctx);
      if (op.op !== 'remove') cloneJson(op.value, 0, ctx, i, op.path);
    });
    return undefined;
  } catch (error) {
    if (error instanceof PatchError) return error;
    throw error;
  }
}

