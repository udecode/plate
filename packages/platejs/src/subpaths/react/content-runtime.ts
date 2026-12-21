import type { CompiledKit } from '../../core';

type RootProvider = typeof import('./provider').ScopedEditorRoot;

/** React editors support scoped views even with an empty plugin list. */
export const editorProviders = new WeakMap<object, RootProvider>();

export const CONTENT_RUNTIME = Symbol('react.content');
// The kit matches frozen configured inputs by identity.
export const configuredRuntimes = new WeakMap<object, ContentRuntime>();

export interface ContentRuntime {
  readonly Root: RootProvider;
  readonly ViewAttributeLayer: typeof import('./attributes').ViewAttributeLayer;
  readonly registry: import('../../react').PlateViewStage;
  readonly pointer: typeof import('./content-pointer').bindContentPointer;
}

/** Compiled entries preserve the configured input even when the kit merges handles. */
export function findContentRuntime(kit?: CompiledKit) {
  for (const { source } of kit?.pluginsOrdered ?? []) {
    if (!source) continue;
    if (CONTENT_RUNTIME in source) {
      return source[CONTENT_RUNTIME] as ContentRuntime;
    }
    const runtime = configuredRuntimes.get(source);
    if (runtime) return runtime;
  }
  return undefined;
}
