import type { FileSystem } from '../../src/validators/path.js';

/**
 * In-memory FileSystem. `pathMappings` drives realpath (a missing key is
 * ENOENT); `directories` lists the real paths that stat reports as a
 * directory. Any other path stats as a regular file.
 */
export function createMockFs(
  pathMappings: Map<string, string | Error>,
  directories: Iterable<string> = [],
): FileSystem {
  const dirs = new Set(directories);
  return {
    async realpath(path) {
      const result = pathMappings.get(path);
      if (result instanceof Error) throw result;
      if (!result) {
        const err = new Error(`ENOENT: no such file or directory, realpath '${path}'`);
        (err as NodeJS.ErrnoException).code = 'ENOENT';
        throw err;
      }
      return result;
    },
    async stat(path) {
      return { isDirectory: () => dirs.has(path) };
    },
  };
}

export function createFsError(code: string, path: string): NodeJS.ErrnoException {
  const messages: Record<string, string> = {
    ENOENT: 'no such file or directory',
    EACCES: 'permission denied',
    EPERM: 'operation not permitted',
    ENOTDIR: 'not a directory',
  };
  const err = new Error(`${code}: ${messages[code] || 'unknown error'}, realpath '${path}'`);
  (err as NodeJS.ErrnoException).code = code;
  return err as NodeJS.ErrnoException;
}
