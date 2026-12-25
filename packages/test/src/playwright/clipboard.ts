import { AsyncLocalStorage } from 'node:async_hooks';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Locator } from '@playwright/test';

import { captureNativeClipboardPayload } from './clipboard-events';
import type { SurfaceTarget } from './surface';

export {
  clearKernelTraceThroughHandle,
  copyPayloadThroughEvent,
  cutPayloadThroughEvent,
  insertDataThroughHandle,
  pastePayloadThroughEvent,
} from './clipboard-events';

const resolveClipboardLockPath = () => {
  const override = process.env.PLATE_CLIPBOARD_LOCK_PATH?.trim();
  if (override) return override;

  const uid = process.getuid?.();
  const suffix = uid === undefined ? '' : `-${uid}`;
  const dir = process.platform === 'win32' ? tmpdir() : '/tmp';

  return join(dir, `editor-browser-clipboard${suffix}.lock`);
};

const CLIPBOARD_LOCK_RETRY_MS = 2;
const CLIPBOARD_LOCK_TIMEOUT_MS = 30_000;
const clipboardLockContext = new AsyncLocalStorage<boolean>();
let sharedLockSeq = 0;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const sharedWritersDir = (lockPath: string) => `${lockPath}.writers`;

const hasActiveSharedClipboardWriters = (lockPath: string) => {
  const dir = sharedWritersDir(lockPath);
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return false;
  }
  if (entries.length === 0) return false;
  const now = Date.now();
  let active = false;
  for (const name of entries) {
    const full = join(dir, name);
    try {
      const ageMs = now - statSync(full).mtimeMs;
      if (ageMs > CLIPBOARD_LOCK_TIMEOUT_MS) {
        unlinkSync(full);
      } else {
        active = true;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        active = true;
      }
    }
  }
  return active;
};

/** Run a callback while holding the shared clipboard access lock. */
export const withExclusiveClipboardAccess = async <T>(
  work: () => Promise<T> | T
) => {
  if (clipboardLockContext.getStore()) {
    return work();
  }

  const lockPath = resolveClipboardLockPath();
  let acquired = false;
  const startedAt = Date.now();

  while (Date.now() - startedAt < CLIPBOARD_LOCK_TIMEOUT_MS) {
    try {
      writeFileSync(lockPath, String(process.pid), {
        flag: 'wx',
      });
      acquired = true;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }

      try {
        const ageMs = Date.now() - statSync(lockPath).mtimeMs;

        if (ageMs > CLIPBOARD_LOCK_TIMEOUT_MS) {
          unlinkSync(lockPath);
        }
      } catch (lockError) {
        if ((lockError as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw lockError;
        }
      }

      await sleep(CLIPBOARD_LOCK_RETRY_MS);
    }
  }

  if (!acquired) {
    throw new Error(
      `Timed out waiting for exclusive clipboard access after ${CLIPBOARD_LOCK_TIMEOUT_MS}ms`
    );
  }

  try {
    while (
      hasActiveSharedClipboardWriters(lockPath) &&
      Date.now() - startedAt < CLIPBOARD_LOCK_TIMEOUT_MS
    ) {
      await sleep(CLIPBOARD_LOCK_RETRY_MS);
    }
    return await clipboardLockContext.run(true, work);
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // Ignore lock cleanup races on process shutdown.
    }
  }
};

// Shared write-only lock for copy/cut event capture that only reads
// event.clipboardData synchronously and never reads the OS pasteboard.
// Concurrent shared copies proceed in parallel while staying strictly
// mutually exclusive with withExclusiveClipboardAccess readers/pastes.
const withSharedClipboardWriteAccess = async <T>(
  work: () => Promise<T> | T
) => {
  if (clipboardLockContext.getStore()) {
    return work();
  }

  const lockPath = resolveClipboardLockPath();
  const writersDir = sharedWritersDir(lockPath);
  mkdirSync(writersDir, { recursive: true });
  sharedLockSeq += 1;
  const markerPath = join(writersDir, `${process.pid}.${sharedLockSeq}`);
  const startedAt = Date.now();
  let marked = false;

  while (Date.now() - startedAt < CLIPBOARD_LOCK_TIMEOUT_MS) {
    if (existsSync(lockPath)) {
      try {
        if (
          Date.now() - statSync(lockPath).mtimeMs >
          CLIPBOARD_LOCK_TIMEOUT_MS
        ) {
          unlinkSync(lockPath);
        }
      } catch {
        // Ignore race.
      }
      await sleep(CLIPBOARD_LOCK_RETRY_MS);
      continue;
    }

    writeFileSync(markerPath, String(process.pid));
    if (!existsSync(lockPath)) {
      marked = true;
      break;
    }
    try {
      unlinkSync(markerPath);
    } catch {
      // Ignore cleanup race.
    }
    await sleep(CLIPBOARD_LOCK_RETRY_MS);
  }

  if (!marked) {
    throw new Error(
      `Timed out waiting for shared clipboard write access after ${CLIPBOARD_LOCK_TIMEOUT_MS}ms`
    );
  }

  try {
    return await work();
  } finally {
    try {
      unlinkSync(markerPath);
    } catch {
      // Ignore cleanup race.
    }
  }
};

export const writeClipboardText = async (
  surface: SurfaceTarget,
  text: string
) => {
  await surface.evaluate(async (value) => {
    await navigator.clipboard.writeText(value);
  }, text);
};

export const writeClipboardHtml = async (
  surface: SurfaceTarget,
  html: string,
  text?: string
) => {
  await surface.evaluate(
    async ({ html: nextHtml, text: nextText }) => {
      const plain =
        nextText ??
        (() => {
          const container = document.createElement('div');
          container.innerHTML = nextHtml;
          return container.textContent ?? '';
        })();
      const item = new ClipboardItem({
        'text/html': new Blob([nextHtml], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      });

      await navigator.clipboard.write([item]);
    },
    { html, text }
  );
};

export const readClipboardText = async (surface: SurfaceTarget) =>
  surface.evaluate(async () => navigator.clipboard.readText());

export const readClipboardHtml = async (surface: SurfaceTarget) =>
  surface.evaluate(async () => {
    const contents = await navigator.clipboard.read();

    for (const item of contents) {
      if (item.types.includes('text/html')) {
        const blob = await item.getType('text/html');
        return blob.text();
      }
    }

    return null;
  });

export const readClipboardTypes = async (surface: SurfaceTarget) =>
  surface.evaluate(async () => {
    const contents = await navigator.clipboard.read();
    const types = new Set<string>();

    for (const item of contents) {
      item.types.forEach((type) => {
        types.add(type);
      });
    }

    return Array.from(types);
  });

export const readClipboardPayload = async (surface: SurfaceTarget) =>
  surface.evaluate(async () => {
    const contents = await navigator.clipboard.read();
    const types = new Set<string>();
    let html: string | null = null;
    let text: string | null = null;

    for (const item of contents) {
      for (const type of item.types) {
        types.add(type);
      }
      if (html === null && item.types.includes('text/html')) {
        const blob = await item.getType('text/html');
        html = await blob.text();
      }
      if (text === null && item.types.includes('text/plain')) {
        const blob = await item.getType('text/plain');
        text = await blob.text();
      }
    }

    if (text === null) {
      text = await navigator.clipboard.readText().catch(() => '');
    }

    return {
      html,
      text,
      types: Array.from(types),
    };
  });

export const toPlainText = async (surface: SurfaceTarget, html: string) =>
  surface.evaluate((markup) => {
    const container = document.createElement('div');
    container.innerHTML = markup;
    return container.textContent ?? '';
  }, html);

/** Capture the payload written by the editor during a real copy shortcut. */
export const copyPayloadThroughNativeEvent = async (
  root: Locator,
  runPress?: (press: () => Promise<void>) => Promise<void>
) =>
  withSharedClipboardWriteAccess(() =>
    captureNativeClipboardPayload(root, 'copy', runPress)
  );

/** Capture the payload written by the editor during a real cut shortcut. */
export const cutPayloadThroughNativeEvent = async (
  root: Locator,
  runPress?: (press: () => Promise<void>) => Promise<void>
) =>
  withSharedClipboardWriteAccess(() =>
    captureNativeClipboardPayload(root, 'cut', runPress)
  );
