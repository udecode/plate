const maybeProcess = (
  globalThis as { process?: { env?: Record<string, string | undefined> } }
).process;

/**
 * Runtime-neutral production flag safe in browsers, Workers, Deno, Bun, and Node
 * where `globalThis.process` may be undefined.
 */
export const IS_PRODUCTION = maybeProcess?.env?.NODE_ENV === 'production';
