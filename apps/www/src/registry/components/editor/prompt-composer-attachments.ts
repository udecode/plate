import {
  classifyPromptPaste,
  type PromptQueueItem,
  type PromptStashAttachment,
} from 'platejs/agent/prompt';
import { isComposingKeyEvent } from 'platejs/dom';
import type * as React from 'react';

import type { PromptEditorKeyDownInfo } from './prompt-editor-types';

const MAX_TEXT_FILE_BYTES = 256 * 1024;
const MAX_IMAGE_INLINE_BYTES = 512 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const IMAGE_MIME = /^image\/(?:png|jpeg|jpg|webp|gif)$/i;
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i;
const TEXT_MIME =
  /^(?:text\/|application\/(?:json|xml|yaml|x-yaml|javascript|typescript|x-sh|sql))/;
const CODE_FILE =
  /\.(?:md|mdx|json|jsonc|csv|tsv|ya?ml|toml|xml|html?|css|scss|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|sql|graphql)$/i;
const CODE_MIME =
  /(?:json|csv|markdown|xml|yaml|javascript|typescript|x-sh|sql|html|css)/i;

/** Returns whether an attachment filename or MIME type represents code/structured text. */
export const isPromptCodeAttachment = (
  name: string,
  mimeType?: string
): boolean =>
  Boolean((mimeType && CODE_MIME.test(mimeType)) || CODE_FILE.test(name));

/** Client attachment preserving server-safe metadata alongside the optional live `File`. */
export type PromptComposerAttachment = PromptStashAttachment &
  Readonly<{ file?: File }>;

/** Queued or submitted prompt item carrying unified client attachments. */
export type PromptComposerItem = Omit<PromptQueueItem, 'attachments'> &
  Readonly<{ attachments?: readonly PromptComposerAttachment[] }>;

const isTextFile = (file: File) =>
  TEXT_MIME.test(file.type) || CODE_FILE.test(file.name);

const inferImageMime = (file: File): string | null => {
  if (IMAGE_MIME.test(file.type)) {
    const lower = file.type.toLowerCase();
    return lower === 'image/jpg' ? 'image/jpeg' : lower;
  }
  const ext = file.name.match(IMAGE_EXT)?.[0]?.toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return null;
};

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x80_00) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x80_00));
  }
  return btoa(binary);
};

const downscaleImageDataUrl = async (file: File) => {
  if (
    typeof createImageBitmap !== 'function' ||
    typeof document === 'undefined'
  ) {
    return null;
  }
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(
        1,
        1600 / Math.max(bitmap.width, bitmap.height, 1)
      );
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.7, 0.55]) {
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const comma = dataUrl.indexOf(',');
        if (comma === -1) continue;
        const sizeBytes = Math.floor(((dataUrl.length - comma - 1) * 3) / 4);
        if (sizeBytes > 0 && sizeBytes <= MAX_IMAGE_INLINE_BYTES) {
          return { dataUrl, mimeType: 'image/jpeg', sizeBytes };
        }
      }
      return null;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
};

/** Synchronously validates a `File` and builds a unified `PromptComposerAttachment` stub. */
export const makePromptAttachmentStub = (
  file: File,
  id: string
): PromptComposerAttachment | null => {
  if (file.size === 0 || file.size > MAX_FILE_BYTES) return null;
  const imageMime = inferImageMime(file);
  return {
    file,
    id,
    mimeType:
      imageMime ??
      (file.type ||
        (CODE_FILE.test(file.name)
          ? 'text/plain'
          : 'application/octet-stream')),
    name: file.name || 'Untitled file',
    sizeBytes: file.size,
  };
};

/** Asynchronously hydrates inline `dataUrl` or `textContent` on a client attachment stub. */
export const hydratePromptAttachment = async (
  stub: PromptComposerAttachment
): Promise<PromptComposerAttachment> => {
  const { file } = stub;
  if (!file) return stub;
  const imageMime = inferImageMime(file);
  if (imageMime) {
    try {
      if (file.size <= MAX_IMAGE_INLINE_BYTES) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        return {
          ...stub,
          dataUrl: `data:${imageMime};base64,${bytesToBase64(bytes)}`,
        };
      }
      const scaled = await downscaleImageDataUrl(file);
      return scaled ? { ...stub, ...scaled } : stub;
    } catch {
      return stub;
    }
  }
  if (!isTextFile(file) || file.size > MAX_TEXT_FILE_BYTES) return stub;
  try {
    return { ...stub, textContent: await file.text() };
  } catch {
    return stub;
  }
};

/** Builds initial attachment stubs from caller-provided `File` handles. */
export const makeInitialPromptAttachments = (
  files?: readonly File[]
): readonly PromptComposerAttachment[] =>
  (files ?? [])
    .map((file, i) => makePromptAttachmentStub(file, `init-${i + 1}`))
    .filter((item): item is PromptComposerAttachment => Boolean(item));

/** Classifies pasted text and returns a folded attachment when it exceeds the threshold. */
export const makeFoldedPasteAttachment = (
  text: string,
  options: Readonly<{
    currentLength: number;
    foldLines?: number;
    foldMaxChars?: number;
    id: string;
    pasteFilename?: string;
    raw?: boolean;
  }>
): PromptComposerAttachment | null => {
  const { byteLength, disposition, lineCount } = classifyPromptPaste(text, {
    bypassAutoFold: options.raw,
    currentLength: options.currentLength,
    maxChars: options.foldMaxChars,
    maxLines: options.foldLines,
  });
  if (disposition !== 'fold') return null;
  const name = options.pasteFilename ?? `Pasted text +${lineCount} lines`;
  const file =
    typeof File !== 'undefined'
      ? new File([text], name, { type: 'text/plain' })
      : undefined;
  return {
    file,
    id: options.id,
    mimeType: 'text/plain',
    name,
    sizeBytes: byteLength,
    textContent: text,
  };
};

/** Extracts live `File` handles from a unified attachment list. */
export const promptAttachmentFiles = (
  attachments?: readonly PromptComposerAttachment[]
): readonly File[] =>
  attachments ? attachments.flatMap((a) => (a.file ? [a.file] : [])) : [];

/** Appends valid file stubs synchronously, then hydrates inline content in place. */
export const attachPromptFiles = async (
  files: FileList | Iterable<File> | null | undefined,
  nextId: (prefix: string) => string,
  updateAttachments: (
    updater: (
      prev: readonly PromptComposerAttachment[]
    ) => readonly PromptComposerAttachment[]
  ) => void
): Promise<number> => {
  if (!files) return 0;
  const stubs = Array.from(files)
    .map((file) => makePromptAttachmentStub(file, nextId('file')))
    .filter((item): item is PromptComposerAttachment => Boolean(item));
  if (stubs.length === 0) return 0;
  updateAttachments((prev) => [...prev, ...stubs]);
  const hydrated = await Promise.all(stubs.map(hydratePromptAttachment));
  const byId = new Map(hydrated.map((item) => [item.id, item]));
  updateAttachments((prev) => prev.map((item) => byId.get(item.id) ?? item));
  return stubs.length;
};

/** Handles editor clipboard paste for files and auto-folded large text. */
export const handlePromptComposerPaste = (
  event: React.ClipboardEvent<HTMLDivElement>,
  info: Readonly<{ rawPaste?: boolean }> | undefined,
  handlers: Readonly<{
    addFiles: (files: FileList) => Promise<number>;
    addPaste: (text: string, raw?: boolean) => boolean;
  }>
) => {
  if (event.clipboardData.files.length > 0) {
    event.preventDefault();
    void handlers.addFiles(event.clipboardData.files);
    return;
  }
  if (event.clipboardData.getData('application/x-slate-fragment')) return;
  if (
    handlers.addPaste(
      event.clipboardData.getData('text/plain'),
      Boolean(info?.rawPaste)
    )
  ) {
    event.preventDefault();
  }
};

/** Dispatches composer-level keyboard shortcuts using Plate selection boundaries. */
export const dispatchPromptComposerKeyDown = (
  event: React.KeyboardEvent<HTMLElement>,
  info: PromptEditorKeyDownInfo | undefined,
  ctx: Readonly<{
    busy: boolean;
    canStash: boolean;
    draft: string;
    editingId: string | null;
    hasDraft: boolean;
    hasHistory: boolean;
    hasPinned: boolean;
    hasSend: boolean;
    historyIndex: number;
    queueItems: readonly PromptQueueItem[];
    onCancelEdit: () => void;
    onEditLatest: () => void;
    onHistory: (direction: 'down' | 'up') => void;
    onStash: () => void;
    onSteerDraft: () => void;
    onSteerItem: (id: string) => void;
  }>
) => {
  if (isComposingKeyEvent(event) || typeof event.key !== 'string') return;
  const mod = event.metaKey || event.ctrlKey;
  if (
    ctx.canStash &&
    ctx.editingId === null &&
    mod &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 's' &&
    (ctx.hasDraft || ctx.hasPinned)
  ) {
    event.preventDefault();
    ctx.onStash();
    return;
  }
  if (
    ctx.editingId === null &&
    !info?.menuOpen &&
    !mod &&
    !event.altKey &&
    !event.shiftKey &&
    ((event.key === 'ArrowUp' && (info?.atStart ?? true) && ctx.hasHistory) ||
      (event.key === 'ArrowDown' &&
        (info?.atEnd ?? true) &&
        ctx.historyIndex >= 0))
  ) {
    event.preventDefault();
    ctx.onHistory(event.key === 'ArrowUp' ? 'up' : 'down');
    return;
  }
  if (ctx.hasSend && event.key === 'Enter' && mod && !event.altKey) {
    const target = event.shiftKey ? ctx.queueItems[0] : undefined;
    if (
      event.shiftKey
        ? !target
        : ctx.editingId === null && !(ctx.busy && ctx.hasDraft)
    ) {
      return;
    }
    event.preventDefault();
    if (!event.repeat) {
      if (target) ctx.onSteerItem(target.id);
      else ctx.onSteerDraft();
    }
    return;
  }
  if (
    event.key === 'ArrowUp' &&
    event.altKey &&
    !mod &&
    !event.shiftKey &&
    ctx.queueItems.length > 0 &&
    (ctx.draft.length === 0 || Boolean(info?.atStart))
  ) {
    event.preventDefault();
    ctx.onEditLatest();
    return;
  }
  if (event.key === 'Escape' && ctx.editingId !== null) {
    event.preventDefault();
    ctx.onCancelEdit();
  }
};
