export type PatchErrorCode =
  | 'invalid-patch'
  | 'invalid-operation'
  | 'invalid-path'
  | 'unsafe-path'
  | 'invalid-value'
  | 'path-not-found'
  | 'index-out-of-bounds'
  | 'test-failed'
  | 'limit-exceeded';

/**
 * Error with the failing operation index and path. Messages never include document or patch values.
 */
export class PatchError extends Error {
  readonly code: PatchErrorCode;
  /** Index of the failing operation, or -1 when the patch itself is invalid. */
  readonly index: number;
  readonly path: string | undefined;

  constructor(code: PatchErrorCode, message: string, index = -1, path?: string) {
    const where = index >= 0 ? `operation ${index}${path !== undefined ? ` (${JSON.stringify(truncate(path))})` : ''}: ` : '';
    super(where + message);
    this.name = 'PatchError';
    this.code = code;
    this.index = index;
    this.path = path;
  }
}

function truncate(s: string): string {
  return s.length > 200 ? `${s.slice(0, 197)}...` : s;
}
