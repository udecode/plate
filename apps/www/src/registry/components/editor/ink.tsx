'use client';

import {
  encodeInkStrokePayload,
  type InkStrokePlaybackPayload,
} from 'platejs/ink';
import { InkContent, InkPlugin } from 'platejs/ink/react';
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

function InkLayerContent(props: { children: React.ReactNode }) {
  const tool = useViewStore(InkPlugin, (state) => state.tool);

  return (
    <InkContent
      {...props}
      className="[--ink-highlight-blend:multiply] dark:[--ink-highlight-blend:screen]"
      style={
        tool && tool.type !== 'lasso'
          ? ({ '--ink-cursor': 'none' } as React.CSSProperties)
          : undefined
      }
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
