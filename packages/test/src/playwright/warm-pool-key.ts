import type { BrowserContextOptions } from '@playwright/test';

const readOptionMode = (option: unknown): string => {
  if (typeof option === 'string') return option;
  if (option && typeof option === 'object' && 'mode' in option) {
    const { mode } = option as { mode?: unknown };
    if (typeof mode === 'string') return mode;
  }
  return 'off';
};

export const serializeWarmPoolKey = (input: unknown): string | null => {
  if (input === null || input === undefined) return JSON.stringify(input);
  if (
    typeof input === 'boolean' ||
    typeof input === 'number' ||
    typeof input === 'string'
  ) {
    return JSON.stringify(input);
  }
  if (typeof input === 'function' || typeof input === 'symbol') return null;
  if (input instanceof Date) {
    return JSON.stringify({ $date: input.toISOString() });
  }
  if (input instanceof URL) {
    return JSON.stringify({ $url: input.href });
  }
  if (input instanceof RegExp) {
    return JSON.stringify({ $re: input.source, flags: input.flags });
  }
  if (input instanceof Uint8Array) {
    return JSON.stringify({ $bytes: Buffer.from(input).toString('base64') });
  }
  if (Array.isArray(input)) {
    const items: string[] = [];
    for (const item of input) {
      const encoded = serializeWarmPoolKey(item);
      if (encoded === null) return null;
      items.push(encoded);
    }
    return `[${items.join(',')}]`;
  }
  if (typeof input === 'object') {
    const proto = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) return null;
    const entries: string[] = [];
    for (const key of Object.keys(input).sort()) {
      const field = (input as Record<string, unknown>)[key];
      if (field === undefined) continue;
      const encoded = serializeWarmPoolKey(field);
      if (encoded === null) return null;
      entries.push(`${JSON.stringify(key)}:${encoded}`);
    }
    return `{${entries.join(',')}}`;
  }
  return null;
};

export const canReuseWarmPage = ({
  annotations,
  browserName,
  contextOptions,
  reuseContext = false,
  screenshot,
  storageState,
  trace,
  video,
}: {
  annotations: ReadonlyArray<{ description?: string; type: string }>;
  browserName: string;
  contextOptions?: BrowserContextOptions;
  reuseContext?: boolean;
  screenshot: unknown;
  storageState: unknown;
  trace: unknown;
  video: unknown;
}) =>
  process.env.PLATE_BROWSER_REUSE_PAGE !== '0' &&
  !reuseContext &&
  browserName === 'chromium' &&
  storageState === undefined &&
  !contextOptions?.recordHar &&
  !contextOptions?.recordVideo &&
  readOptionMode(trace) === 'off' &&
  readOptionMode(video) === 'off' &&
  readOptionMode(screenshot) !== 'on' &&
  !annotations.some(
    (a) =>
      a.type.endsWith('-browser-profile') &&
      (a.description === 'heavy' ||
        a.description === 'serial' ||
        a.description === 'context-heavy')
  );
