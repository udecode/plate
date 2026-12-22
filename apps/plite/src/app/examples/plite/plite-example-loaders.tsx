'use client';

import dynamic from 'next/dynamic';
import { type ComponentType, createElement, useSyncExternalStore } from 'react';

type PliteExampleLoaderComponent = ComponentType & {
  preload: () => Promise<void>;
};

const createPliteExampleLoader = (
  loader: () => Promise<{ default: ComponentType }>
): PliteExampleLoaderComponent => {
  let resolved: ComponentType | null = null;
  let pending: Promise<ComponentType> | null = null;
  const listeners = new Set<() => void>();

  const load = () => {
    pending ??= loader().then((mod) => {
      resolved = mod.default;
      for (const listener of listeners) {
        listener();
      }
      return resolved;
    });
    return pending;
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (!resolved) {
      void load();
    }
    return () => {
      listeners.delete(listener);
    };
  };

  const getSnapshot = () => resolved !== null;
  const getServerSnapshot = () => false;

  function PliteExampleLazy() {
    const ready = useSyncExternalStore(
      subscribe,
      getSnapshot,
      getServerSnapshot
    );

    return ready && resolved ? createElement(resolved) : null;
  }

  PliteExampleLazy.preload = async () => {
    await load();
  };

  return PliteExampleLazy;
};

export const pliteExampleComponents = {
  'authored-changes': createPliteExampleLoader(
    () => import('./_examples/authored-changes')
  ),
  'android-tests': createPliteExampleLoader(
    () => import('./_examples/android-tests')
  ),
  'check-lists': createPliteExampleLoader(
    () => import('./_examples/check-lists')
  ),
  'code-highlighting': createPliteExampleLoader(
    () => import('./_examples/code-highlighting')
  ),
  'collaboration-demo': createPliteExampleLoader(
    () => import('@/registry/examples/collaboration-demo')
  ),
  'comment-mode': createPliteExampleLoader(
    () => import('./_examples/comment-mode')
  ),
  'content-completion': createPliteExampleLoader(
    () => import('./_examples/content-completion')
  ),
  'cross-editor-drag': createPliteExampleLoader(
    () => import('./_examples/cross-editor-drag')
  ),
  'custom-placeholder': createPliteExampleLoader(
    () => import('./_examples/custom-placeholder')
  ),
  'decorations-async': createPliteExampleLoader(
    () => import('./_examples/decorations-async')
  ),
  'document-state': createPliteExampleLoader(
    () => import('./_examples/document-state')
  ),
  'dom-coverage-boundaries': createPliteExampleLoader(
    () => import('./_examples/dom-coverage-boundaries')
  ),
  'editable-voids': createPliteExampleLoader(
    () => import('./_examples/editable-voids')
  ),
  embeds: createPliteExampleLoader(() => import('./_examples/embeds')),
  'external-text': dynamic(() => import('./_examples/external-text'), {
    loading: () => null,
    ssr: true,
  }),
  'focus-render': createPliteExampleLoader(
    () => import('./_examples/focus-render')
  ),
  'forced-layout': createPliteExampleLoader(
    () => import('./_examples/forced-layout')
  ),
  'hidden-content-blocks': createPliteExampleLoader(
    () => import('./_examples/hidden-content-blocks')
  ),
  'hovering-toolbar': createPliteExampleLoader(
    () => import('./_examples/hovering-toolbar')
  ),
  'huge-document': createPliteExampleLoader(
    () => import('./_examples/huge-document')
  ),
  iframe: createPliteExampleLoader(() => import('./_examples/iframe')),
  images: createPliteExampleLoader(() => import('./_examples/images')),
  'inline-void-drag': createPliteExampleLoader(
    () => import('./_examples/inline-void-drag')
  ),
  inlines: createPliteExampleLoader(() => import('./_examples/inlines')),
  linting: createPliteExampleLoader(() => import('./_examples/linting')),
  'markdown-preview': createPliteExampleLoader(
    () => import('./_examples/markdown-preview')
  ),
  'markdown-shortcuts': createPliteExampleLoader(
    () => import('./_examples/markdown-shortcuts')
  ),
  mentions: createPliteExampleLoader(() => import('./_examples/mentions')),
  'multi-root-document': createPliteExampleLoader(
    () => import('./_examples/multi-root-document')
  ),
  pagination: createPliteExampleLoader(() => import('./_examples/pagination')),
  'paste-html': createPliteExampleLoader(
    () => import('./_examples/paste-html')
  ),
  'plate-dnd-cross-editor': createPliteExampleLoader(
    () => import('./_examples/plate-dnd-cross-editor')
  ),
  'persistent-annotation-anchors': createPliteExampleLoader(
    () => import('./_examples/persistent-annotation-anchors')
  ),
  'plate-schema-descriptors': createPliteExampleLoader(
    () => import('./_examples/plate-schema-descriptors')
  ),
  plaintext: createPliteExampleLoader(() => import('./_examples/plaintext')),
  'read-only': createPliteExampleLoader(() => import('./_examples/read-only')),
  'render-contract': createPliteExampleLoader(
    () => import('./_examples/render-contract')
  ),
  richtext: createPliteExampleLoader(() => import('./_examples/richtext')),
  'schema-reconfiguration': createPliteExampleLoader(
    () => import('./_examples/schema-reconfiguration')
  ),
  'unknown-preserve': createPliteExampleLoader(
    () => import('./_examples/unknown-preserve')
  ),
  'search-highlighting': createPliteExampleLoader(
    () => import('./_examples/search-highlighting')
  ),
  'shadow-dom': createPliteExampleLoader(
    () => import('./_examples/shadow-dom')
  ),
  styling: createPliteExampleLoader(() => import('./_examples/styling')),
  'sync-collaboration': createPliteExampleLoader(
    () => import('./_examples/sync-collaboration')
  ),
  'synced-blocks': createPliteExampleLoader(
    () => import('./_examples/synced-blocks')
  ),
  tables: createPliteExampleLoader(() => import('./_examples/tables')),
  'widget-replace-decorations': createPliteExampleLoader(
    () => import('./_examples/widget-replace-decorations')
  ),
} satisfies Record<string, ComponentType>;

export type PliteExampleId = keyof typeof pliteExampleComponents;

export const preloadPliteExample = async (exampleId: PliteExampleId) => {
  const component = pliteExampleComponents[
    exampleId
  ] as Partial<PliteExampleLoaderComponent>;
  if (typeof component.preload === 'function') {
    await component.preload();
  }
};
