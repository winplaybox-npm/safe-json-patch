import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PatchError, applyPatch, applyPatchOrThrow, formatPointer, jsonEqual, parsePointer, validatePatch, type JsonValue } from '../src/index.js';

const doc = () => ({ user: { name: 'Ada', tags: ['a', 'b'] }, count: 1 });

function fail(document: unknown, patch: unknown[], opts = {}) {
  const r = applyPatch(document, patch, opts);
  if (r.ok) throw new Error('expected failure');
  return r.error;
}

describe('operations', () => {
  it('add sets members, inserts and appends to arrays', () => {
    const out = applyPatchOrThrow(doc(), [
      { op: 'add', path: '/user/email', value: 'ada@example.com' },
      { op: 'add', path: '/user/tags/0', value: 'first' },
      { op: 'add', path: '/user/tags/-', value: 'last' },
      { op: 'add', path: '/user/tags/4', value: 'end' },
    ]);
    expect(out).toEqual({ user: { name: 'Ada', email: 'ada@example.com', tags: ['first', 'a', 'b', 'last', 'end'] }, count: 1 });
  });

  it('remove and replace', () => {
    expect(applyPatchOrThrow(doc(), [{ op: 'remove', path: '/user/tags/0' }, { op: 'replace', path: '/count', value: 2 }, { op: 'remove', path: '/user/name' }]))
      .toEqual({ user: { tags: ['b'] }, count: 2 });
  });

  it('test compares structurally', () => {
    expect(applyPatch(doc(), [{ op: 'test', path: '/user', value: { tags: ['a', 'b'], name: 'Ada' } }]).ok).toBe(true);
    expect(fail(doc(), [{ op: 'test', path: '/user/tags', value: ['b', 'a'] }]).code).toBe('test-failed');
    expect(fail(doc(), [{ op: 'test', path: '/count', value: '1' }]).code).toBe('test-failed');
  });

  it('root paths', () => {
    expect(applyPatchOrThrow(doc(), [{ op: 'replace', path: '', value: [1] }])).toEqual([1]);
    expect(applyPatchOrThrow(doc(), [{ op: 'add', path: '', value: null }])).toBeNull();
    expect(applyPatch(doc(), [{ op: 'test', path: '', value: doc() }]).ok).toBe(true);
    expect(fail(doc(), [{ op: 'remove', path: '' }]).code).toBe('invalid-path');
  });

  it('escaped pointers', () => {
    const out = applyPatchOrThrow({ 'a/b': { 'm~n': 1 } }, [{ op: 'replace', path: '/a~1b/m~0n', value: 2 }]);
    expect(out).toEqual({ 'a/b': { 'm~n': 2 } });
    expect(parsePointer('/a~1b/m~0n')).toEqual(['a/b', 'm~n']);
    expect(formatPointer(['a/b', 'm~n'])).toBe('/a~1b/m~0n');
    expect(() => parsePointer('/a~2')).toThrow(PatchError);
    expect(() => parsePointer('a')).toThrow(PatchError);
  });

  it('empty-string keys are valid', () => {
    expect(applyPatchOrThrow({}, [{ op: 'add', path: '/', value: 1 }])).toEqual({ '': 1 });
  });
});

describe('array boundaries and missing parents', () => {
  it.each([
    [[{ op: 'add', path: '/user/tags/3', value: 'x' }], 'index-out-of-bounds'],
    [[{ op: 'replace', path: '/user/tags/2', value: 'x' }], 'index-out-of-bounds'],
    [[{ op: 'remove', path: '/user/tags/-' }], 'invalid-path'],
    [[{ op: 'add', path: '/user/tags/01', value: 'x' }], 'invalid-path'],
    [[{ op: 'add', path: '/user/tags/-1', value: 'x' }], 'invalid-path'],
    [[{ op: 'add', path: '/missing/child', value: 1 }], 'path-not-found'],
    [[{ op: 'remove', path: '/user/nope' }], 'path-not-found'],
    [[{ op: 'replace', path: '/user/nope', value: 1 }], 'path-not-found'],
    [[{ op: 'add', path: '/count/x', value: 1 }], 'path-not-found'],
    [[{ op: 'test', path: '/user/tags/5', value: 1 }], 'index-out-of-bounds'],
  ])('%j -> %s', (patch, code) => {
    expect(fail(doc(), patch).code).toBe(code);
  });
});

describe('validation and safety', () => {
  it.each([
    ['/__proto__/polluted'],
    ['/constructor/prototype/polluted'],
    ['/user/prototype'],
  ])('rejects unsafe path %s', (path) => {
    const e = fail(doc(), [{ op: 'add', path, value: true }]);
    expect(e.code).toBe('unsafe-path');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects unsafe keys inside values (e.g. from JSON.parse)', () => {
    const value = JSON.parse('{"__proto__": {"polluted": true}}') as JsonValue;
    expect(fail({}, [{ op: 'add', path: '/x', value }]).code).toBe('unsafe-path');
    const allowed = applyPatchOrThrow<{ x: object }>({}, [{ op: 'add', path: '/x', value }], { allowUnsafeKeys: true });
    expect(Object.getPrototypeOf(allowed.x)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects malformed operations', () => {
    expect(fail(doc(), [{ op: 'move', path: '/a', from: '/b' }]).code).toBe('invalid-operation');
    expect(fail(doc(), [{ op: 'add', path: '/a' }]).code).toBe('invalid-operation');
    expect(fail(doc(), [{ op: 'add', path: 5, value: 1 }]).code).toBe('invalid-path');
    expect(fail(doc(), [null]).code).toBe('invalid-operation');
    expect(fail(doc(), 'nope' as unknown as unknown[]).code).toBe('invalid-patch');
    expect(fail(doc(), [{ op: 'add', path: '/a', value: new Date() }]).code).toBe('invalid-value');
    expect(fail(doc(), [{ op: 'add', path: '/a', value: Number.NaN }]).code).toBe('invalid-value');
    expect(fail(doc(), [{ op: 'add', path: '/a', value: undefined }]).code).toBe('invalid-value');
  });

  it('enforces limits', () => {
    const many = Array.from({ length: 3 }, () => ({ op: 'test', path: '', value: null }));
    expect(fail(null, many, { maxOperations: 2 }).code).toBe('limit-exceeded');
    expect(fail({}, [{ op: 'add', path: '/a/b/c', value: 1 }], { maxDepth: 2 }).code).toBe('limit-exceeded');
    let deep: JsonValue = 1;
    for (let i = 0; i < 10; i++) deep = [deep];
    expect(fail({}, [{ op: 'add', path: '/a', value: deep }], { maxDepth: 5 }).code).toBe('limit-exceeded');
  });

  it('errors carry index and path but never values', () => {
    const e = fail({ secret: 'hunter2' }, [
      { op: 'test', path: '/secret', value: 'hunter2' },
      { op: 'test', path: '/secret', value: 'guess-password' },
    ]);
    expect(e).toMatchObject({ code: 'test-failed', index: 1, path: '/secret' });
    expect(e.message).not.toMatch(/hunter2|guess-password/);
  });

  it('validatePatch checks without a document', () => {
    expect(validatePatch([{ op: 'add', path: '/a', value: 1 }])).toBeUndefined();
    expect(validatePatch([{ op: 'add', path: '/__proto__', value: 1 }])?.code).toBe('unsafe-path');
  });
});

describe('immutability', () => {
  it('leaves input untouched on success and failure, and is atomic', () => {
    const input = doc();
    const snapshot = structuredClone(input);
    const ok = applyPatchOrThrow<ReturnType<typeof doc>>(input, [{ op: 'add', path: '/user/tags/-', value: 'c' }]);
    expect(input).toEqual(snapshot);
    expect(ok.user.tags).not.toBe(input.user.tags);
    expect(applyPatch(input, [{ op: 'remove', path: '/count' }, { op: 'remove', path: '/nope' }]).ok).toBe(false);
    expect(input).toEqual(snapshot);
  });

  it('does not alias patch values into the result', () => {
    const value = { nested: [1] };
    const out = applyPatchOrThrow<{ v: { nested: number[] } }>({}, [{ op: 'add', path: '/v', value }]);
    out.v.nested.push(2);
    expect(value.nested).toEqual([1]);
  });

  const json = fc.jsonValue({ maxDepth: 4 }) as fc.Arbitrary<JsonValue>;
  const pathsOf = (v: JsonValue, prefix: string[] = []): string[][] => {
    const here = [prefix];
    if (Array.isArray(v)) return here.concat(...v.map((c, i) => pathsOf(c, [...prefix, String(i)])));
    if (v && typeof v === 'object') return here.concat(...Object.keys(v).map((k) => pathsOf(v[k] as JsonValue, [...prefix, k])));
    return here;
  };

  it('property: replace at any existing path never mutates input and sets the value', () => {
    fc.assert(
      fc.property(json, json, fc.nat(), (document, value, pick) => {
        const paths = pathsOf(document).filter((p) => !p.some((t) => ['__proto__', 'prototype', 'constructor'].includes(t)));
        const tokens = paths[pick % paths.length] as string[];
        const before = structuredClone(document);
        const path = formatPointer(tokens);
        const r = applyPatch(document, [{ op: 'replace', path, value }, { op: 'test', path, value }]);
        expect(jsonEqual(document, before)).toBe(true);
        expect(r.ok).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it('property: add then remove of a new member round-trips', () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.jsonValue({ maxDepth: 2 })), fc.jsonValue({ maxDepth: 2 }), (obj, value) => {
        fc.pre(!('__new' in obj));
        const clean = applyPatch({}, [{ op: 'add', path: '', value: obj as JsonValue }]);
        fc.pre(clean.ok);
        fc.pre(applyPatch({}, [{ op: 'add', path: '', value: value as JsonValue }]).ok);
        const r = applyPatchOrThrow(obj, [{ op: 'add', path: '/__new', value: value as JsonValue }, { op: 'remove', path: '/__new' }]);
        expect(jsonEqual(r, obj)).toBe(true);
      }),
    );
  });
});
