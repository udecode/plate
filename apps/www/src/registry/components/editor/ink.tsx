'use client';

import { provide, slotFacet } from 'platejs';
import {
  encodeInkStrokePayload,
  type InkStrokePlaybackPayload,
  inkBindStrokeText,
} from 'platejs/labs/ink';
import {
  InkContent,
  InkPlugin,
  inkRegisterStrokePayload,
  inkSetStrokeBlobStore,
  inkStoreStrokePayload,
} from 'platejs/labs/ink/react';
import {
  type BlobStore,
  createBlobStore,
  createMemoryBlobRemote,
  createSha256Hasher,
} from 'platejs/labs/workspace';
import { type Editor, useViewStore } from 'platejs/react';
import { memoryStorageAdapter } from 'platejs/sync';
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
  inkSetStrokeBlobStore(editor, blobStore);
  const blobUri = await inkStoreStrokePayload(editor, blobStore, input.payload);

  editor.update((tx) => {
    inkBindStrokeText(tx, {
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
  inkSetStrokeBlobStore(editor, blobStore);
  const entries = inputs.map((input) => {
    const bytes = encodeInkStrokePayload(input.payload);
    const blobUri = `blob:${createSha256Hasher().update(bytes).digestHex()}`;

    inkRegisterStrokePayload(editor, blobUri, input.payload);

    return { blobUri, bytes, input };
  });

  editor.update({ history: 'skip' }, (tx) => {
    for (const { blobUri, input } of entries) {
      inkBindStrokeText(tx, {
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
  InkPlugin,
  provide(slotFacet, {
    component: InkDock,
    name: 'afterEditable',
    pluginKey: InkPlugin.key,
  }),
  provide(slotFacet, {
    component: InkLayerContent,
    name: 'wrapContent',
    pluginKey: InkPlugin.key,
  }),
];
