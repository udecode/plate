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

import { BROWSER_HANDLE_KEY } from './constants';
import type { SurfaceTarget } from './surface';
import type { ClipboardPayloadSnapshot } from './types';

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

export const copyPayloadThroughEvent = async (
  root: Locator
): Promise<ClipboardPayloadSnapshot> =>
  root.evaluate((element: HTMLElement) => {
    const data = new DataTransfer();
    const event = new ClipboardEvent('copy', {
      bubbles: true,
      cancelable: true,
    });

    Object.defineProperty(event, 'clipboardData', {
      value: data,
    });

    element.dispatchEvent(event);

    return {
      html: data.getData('text/html') || null,
      markdown: data.getData('text/markdown') || null,
      fragment: data.getData('application/x-editor-fragment') || null,
      text: data.getData('text/plain'),
      types: Array.from(data.types),
    };
  });

export const cutPayloadThroughEvent = async (
  root: Locator
): Promise<ClipboardPayloadSnapshot> =>
  root.evaluate((element: HTMLElement) => {
    const data = new DataTransfer();
    const event = new ClipboardEvent('cut', {
      bubbles: true,
      cancelable: true,
    });

    Object.defineProperty(event, 'clipboardData', {
      value: data,
    });

    element.dispatchEvent(event);

    return {
      html: data.getData('text/html') || null,
      markdown: data.getData('text/markdown') || null,
      fragment: data.getData('application/x-editor-fragment') || null,
      text: data.getData('text/plain'),
      types: Array.from(data.types),
    };
  });

const captureNativeClipboardPayload = async (
  root: Locator,
  eventName: 'copy' | 'cut',
  runPress: (press: () => Promise<void>) => Promise<void> = (press) => press()
): Promise<ClipboardPayloadSnapshot> => {
  const snapshotKey = `__EDITOR_NATIVE_CLIPBOARD_PAYLOAD_${eventName}_${Date.now()}_${Math.random()}`;
  let cleaned = false;

  const rootAlreadyFocused = await root.evaluate(
    (
      element: HTMLElement,
      { eventName: innerEventName, snapshotKey: innerSnapshotKey }
    ) => {
      const ownerWindow = element.ownerDocument.defaultView;

      if (!ownerWindow) {
        throw new Error('The editor surface has no owner window');
      }

      const snapshots = ownerWindow as unknown as Record<string, unknown>;
      const capture: {
        listener: EventListener;
        payload: ClipboardPayloadSnapshot | null;
      } = {
        listener: () => {},
        payload: null,
      };

      capture.listener = (event) => {
        const data = (event as ClipboardEvent).clipboardData;

        capture.payload = data
          ? {
              html: data.getData('text/html') || null,
              markdown: data.getData('text/markdown') || null,
              fragment: data.getData('application/x-editor-fragment') || null,
              text: data.getData('text/plain'),
              types: Array.from(data.types),
            }
          : {
              html: null,
              markdown: null,
              fragment: null,
              text: '',
              types: [],
            };
      };
      snapshots[innerSnapshotKey] = capture;
      ownerWindow.addEventListener(innerEventName, capture.listener, {
        once: true,
      });
      const active = element.ownerDocument.activeElement;
      return Boolean(
        active && (active === element || element.contains(active))
      );
    },
    { eventName, snapshotKey }
  );

  try {
    const shortcut =
      eventName === 'copy' ? 'ControlOrMeta+C' : 'ControlOrMeta+X';
    await runPress(() =>
      rootAlreadyFocused
        ? root.page().keyboard.press(shortcut)
        : root.press(shortcut)
    );

    const retryDelays = [2, 5, 10, 20];
    for (let attempt = 0; attempt < 50; attempt++) {
      const payload = await root.evaluate((element: HTMLElement, key) => {
        const ownerWindow = element.ownerDocument.defaultView;

        if (!ownerWindow) return null;

        const snapshots = ownerWindow as unknown as Record<
          string,
          { payload?: ClipboardPayloadSnapshot | null } | undefined
        >;
        const capture = snapshots[key];

        if (capture?.payload) {
          delete snapshots[key];
          return capture.payload;
        }

        return null;
      }, snapshotKey);

      if (payload) {
        cleaned = true;
        return payload;
      }

      await sleep(retryDelays[Math.min(attempt, retryDelays.length - 1)]);
    }

    throw new Error(`No native ${eventName} event reached the editor window`);
  } finally {
    if (!cleaned) {
      await root.evaluate(
        (
          element: HTMLElement,
          { eventName: innerEventName2, snapshotKey: innerSnapshotKey2 }
        ) => {
          const ownerWindow = element.ownerDocument.defaultView;

          if (!ownerWindow) return;

          const snapshots = ownerWindow as unknown as Record<string, unknown>;
          const capture = snapshots[innerSnapshotKey2] as
            | { listener?: EventListener }
            | undefined;

          if (capture?.listener) {
            ownerWindow.removeEventListener(innerEventName2, capture.listener);
          }
          delete snapshots[innerSnapshotKey2];
        },
        { eventName, snapshotKey }
      );
    }
  }
};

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

export const pastePayloadThroughEvent = async (
  root: Locator,
  payload: { html?: string | null; fragment?: string | null; text?: string }
) =>
  root.evaluate(
    async (
      element: HTMLElement,
      nextPayload: {
        html?: string | null;
        fragment?: string | null;
        text?: string;
      }
    ) => {
      const data = new DataTransfer();
      const plain =
        nextPayload.text ??
        (() => {
          if (!nextPayload.html) return '';
          const container = element.ownerDocument.createElement('div');
          container.innerHTML = nextPayload.html;
          return container.textContent ?? '';
        })();

      if (nextPayload.html) {
        data.setData('text/html', nextPayload.html);
      }
      if (nextPayload.fragment) {
        data.setData('application/x-editor-fragment', nextPayload.fragment);
      }
      data.setData('text/plain', plain);

      const event = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
      });

      Object.defineProperty(event, 'clipboardData', {
        value: data,
      });

      // An uncanceled paste continues as beforeinput, where Chromium and
      // Firefox editors apply rich content; untrusted events have no default.
      if (element.dispatchEvent(event)) {
        const input = new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertFromPaste',
        });

        Object.defineProperty(input, 'dataTransfer', { value: data });
        element.dispatchEvent(input);
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    },
    payload
  );

export const insertDataThroughHandle = async (
  root: Locator,
  payload: { html?: string | null; fragment?: string | null; text?: string }
) =>
  root.evaluate(
    (
      element: HTMLElement,
      nextPayload: {
        html?: string | null;
        key: string;
        fragment?: string | null;
        text?: string;
      }
    ) => {
      const handle = (element as Record<string, any>)[nextPayload.key];

      if (!handle?.insertData) {
        throw new Error('This editor surface does not expose insertData');
      }

      const plain =
        nextPayload.text ??
        (() => {
          if (!nextPayload.html) return '';
          const container = element.ownerDocument.createElement('div');
          container.innerHTML = nextPayload.html;
          return container.textContent ?? '';
        })();

      handle.insertData({
        html: nextPayload.html ?? undefined,
        fragment: nextPayload.fragment ?? undefined,
        text: plain,
      });
    },
    { ...payload, key: BROWSER_HANDLE_KEY }
  );

export const clearKernelTraceThroughHandle = async (root: Locator) =>
  root.evaluate((element: HTMLElement, key: string) => {
    const handle = (element as Record<string, any>)[key];

    if (!handle?.clearKernelTrace) {
      throw new Error('This editor surface does not expose clearKernelTrace');
    }

    handle.clearKernelTrace();
  }, BROWSER_HANDLE_KEY);
