/**
 * Runtime-neutral production flag safe in browsers, Workers, Deno, Bun, and Node
 * where `globalThis.process` may be undefined.
 */
export const IS_PRODUCTION =
  typeof process !== 'undefined' && process.env?.NODE_ENV === 'production';
