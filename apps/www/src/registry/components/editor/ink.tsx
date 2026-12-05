'use client';

import type { InkTool } from 'platejs/ink';
import {
  encodeInkStrokePayload,
  InkContent,
  InkPlugin,
  type InkStrokePlaybackPayload,
} from 'platejs/ink/react';
import { type Editor, useViewStore } from 'platejs/react';
import { memoryStorageAdapter } from 'platejs/sync/local';
import {
  type BlobStore,
  createBlobStore,
  createMemoryBlobRemote,
  createSha256Hasher,
} from 'platejs/workspace/blobs';
import type * as React from 'react';

import { InkDock } from '@/registry/components/editor/ink-dock';

const svgCursor = (svg: string, x: number, y: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, crosshair`;

const inkCursorFor = (tool: InkTool | null) => {
  if (!tool) return undefined;
  if (tool.type === 'lasso') return 'crosshair';
  if (tool.type === 'erase') {
    const side = Math.min(48, Math.max(8, Math.round(tool.size)));
    const middle = side / 2;

    return svgCursor(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}"><circle cx="${middle}" cy="${middle}" r="${middle - 1}" fill="rgba(255,255,255,0.55)" stroke="#52525b" stroke-width="1"/></svg>`,
      middle,
      middle
    );
  }

  const { color, opacity } = tool.brush;

  if (opacity < 1) {
    return svgCursor(
      `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><rect x="4" y="7" width="12" height="6" rx="1.5" fill="${color}" fill-opacity="${opacity}" stroke="#52525b" stroke-opacity="0.6"/></svg>`,
      10,
      10
    );
  }

  // A data-URL SVG has no text color to inherit, so `currentColor` gets a
  // dark dot in a light ring that reads on light and dark pages.
  const dot =
    color === 'currentColor'
      ? '<circle cx="8" cy="8" r="4.5" fill="#ffffff"/><circle cx="8" cy="8" r="3" fill="#1a1a1a"/>'
      : `<circle cx="8" cy="8" r="3.5" fill="${color}" stroke="#ffffff" stroke-width="1.5"/>`;

  return svgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">${dot}</svg>`,
    8,
    8
  );
};

function InkLayerContent(props: { children: React.ReactNode }) {
  const tool = useViewStore(InkPlugin, (state) => state.tool);

  return (
    <InkContent
      {...props}
      className="[--ink-highlight-blend:multiply] dark:[--ink-highlight-blend:screen]"
      style={{ '--ink-cursor': inkCursorFor(tool) } as React.CSSProperties}
    />
  );
}

/** One editable text block and the stroke playback that wrote it. */
export type InkStrokeTextInput = Readonly<{
  blockId: string;
  endMs: number;
  payload: InkStrokePlaybackPayload;
  startMs: number;
  textSnapshot?: string;
}>;

/** An in-memory content-addressed store for stroke playback payloads. */
export const createInkStrokeBlobStore = (): BlobStore =>
  createBlobStore({
    remote: createMemoryBlobRemote(),
    storage: memoryStorageAdapter(),
  });

/** Stores `input.payload` in `blobStore`, then binds it to `input.blockId`. */
export async function bindInkStrokeText(
  editor: Editor,
  blobStore: BlobStore,
  input: InkStrokeTextInput
) {
  const ink = editor.plugin(InkPlugin);

  ink.api.setStrokeBlobStore(blobStore);
  const blobUri = await ink.api.storeStrokePayload(blobStore, input.payload);

  editor.update((tx) => {
    tx.plugin(InkPlugin).bindStrokeText({
      blobUri,
      blockId: input.blockId,
      endMs: input.endMs,
      startMs: input.startMs,
      textSnapshot: input.textSnapshot,
    });
  });

  return blobUri;
}

/**
 * Binds every input in one update before the first paint. Each `blob:` URI is
 * the SHA-256 of the encoded payload, which is how `BlobStore.put` names it,
 * so the payloads register synchronously and their bytes write through to
 * `blobStore` in the background. `stored` rejects if a stored URI differs.
 */
export function bindInkStrokeTextSync(
  editor: Editor,
  blobStore: BlobStore,
  inputs: readonly InkStrokeTextInput[]
) {
  const ink = editor.plugin(InkPlugin);

  ink.api.setStrokeBlobStore(blobStore);
  const entries = inputs.map((input) => {
    const bytes = encodeInkStrokePayload(input.payload);
    const blobUri = `blob:${createSha256Hasher().update(bytes).digestHex()}`;

    ink.api.registerStrokePayload(blobUri, input.payload);

    return { blobUri, bytes, input };
  });

  editor.update({ history: 'skip' }, (tx) => {
    for (const { blobUri, input } of entries) {
      tx.plugin(InkPlugin).bindStrokeText({
        blobUri,
        blockId: input.blockId,
        endMs: input.endMs,
        startMs: input.startMs,
        textSnapshot: input.textSnapshot,
      });
    }
  });

  const stored = Promise.all(
    entries.map(async ({ blobUri, bytes }) => {
      const { uri } = await blobStore.put(bytes);

      if (uri !== blobUri) {
        throw new Error(
          `Stroke payload stored as ${uri}, bound as ${blobUri}.`
        );
      }

      return uri;
    })
  );

  return { blobUris: entries.map((entry) => entry.blobUri), stored };
}

export const InkKit = [
  InkPlugin.configure({
    slots: {
      afterEditable: InkDock,
      wrapContent: InkLayerContent,
    },
  }),
];
