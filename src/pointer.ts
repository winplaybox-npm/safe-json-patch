import { PatchError } from './errors.js';

export const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

/** Parse an RFC 6901 JSON Pointer into unescaped reference tokens. */
export function parsePointer(pointer: string, index = -1): string[] {
  if (typeof pointer !== 'string') throw new PatchError('invalid-path', 'path must be a string', index);
  if (pointer === '') return [];
  if (pointer[0] !== '/') throw new PatchError('invalid-path', 'path must be empty or start with "/"', index, pointer);
  return pointer
    .slice(1)
    .split('/')
    .map((token) => {
      if (/~[^01]|~$/.test(token)) throw new PatchError('invalid-path', 'invalid "~" escape (use ~0 for "~" and ~1 for "/")', index, pointer);
      return token.replace(/~1/g, '/').replace(/~0/g, '~');
    });
}

export function formatPointer(tokens: readonly string[]): string {
  return tokens.map((t) => '/' + t.replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}
