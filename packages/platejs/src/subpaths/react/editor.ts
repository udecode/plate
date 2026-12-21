import React, { useMemo } from 'react';

import type {
  Selection,
  DocumentValue,
  Descendant,
  CompiledKit,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { installAnchorCommitTracking } from '../anchors/react/tracking';
import { NavigationFeedbackPlugin } from '../navigation/react/feedback';
import { createEditor as createRootEditor } from '../root/base';
import { editorProviders } from './content-runtime';
import { ScopedEditorRoot } from './provider';
import type { Editor } from './types';

/** Configuration options accepted by createEditor and useCreateEditor. */
export interface CreateEditorOptions<_TValue = any, _TPlugins = any> {
  readonly id?: string;
  readonly initialSelection?: Selection | 'start' | 'end' | null;
  readonly lifecycleErrorSink?: (error: unknown) => void;
  readonly initialValue?:
    | DocumentValue
    | readonly Descendant[]
    | {
        readonly document: DocumentValue;
        readonly schema?: unknown;
        readonly selection?: unknown;
      }
    | ((ctx: {
        readonly editor: Editor;
        readonly [key: string]: unknown;
      }) => any);
  readonly plugins?: readonly any[];
  readonly readOnly?: boolean;
  readonly selection?: import('../../core').Selection | null;
  readonly userId?: string;
  readonly value?: DocumentValue | readonly Descendant[];
  readonly [key: string]: unknown;
}

function hasExplicitPluginKey(
  list: readonly unknown[],
  targetKey: string
): boolean {
  for (const item of list) {
    if (Array.isArray(item)) {
      if (hasExplicitPluginKey(item, targetKey)) return true;
      continue;
    }
    const plugin = item as {
      readonly handle?: { readonly key?: string };
      readonly key?: string;
    } | null;
    if (
      plugin &&
      (plugin.handle?.key === targetKey || plugin.key === targetKey)
    ) {
      return true;
    }
  }
  return false;
}

function validateEditorOptions(options: CreateEditorOptions) {
  for (const key of [
    'editor',
    'enabled',
    'shouldNormalizeEditor',
    'skipInitialization',
  ]) {
    if (key in options) throw new TypeError(`Unknown editor option "${key}".`);
  }
  if ('value' in options && 'initialValue' in options) {
    throw new TypeError(
      'Unknown editor option "value". Use "initialValue" to set the document.'
    );
  }
}

/** Creates a React-ready Plate editor instance from a compiled kit or options object. */
export function createEditor<const P extends readonly unknown[]>(
  options: CreateEditorOptions & { readonly plugins: P }
): import('../root/editor').EditorWithPlugins<P>;

export function createEditor(
  kitOrOptions?: CompiledKit | CreateEditorOptions,
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly readOnly?: boolean;
    readonly userId?: string;
  }
): Editor;

export function createEditor(
  kitOrOptions: CompiledKit | CreateEditorOptions = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly readOnly?: boolean;
    readonly userId?: string;
  }
): Editor {
  const isKit =
    typeof kitOrOptions === 'object' &&
    kitOrOptions !== null &&
    'pluginsOrdered' in kitOrOptions;
  let resolvedKitOrOptions = kitOrOptions;
  if (!isKit) {
    const options = (kitOrOptions ?? {}) as CreateEditorOptions & {
      readonly navigationFeedback?: boolean;
      readonly override?: {
        readonly enabled?: Readonly<Record<string, boolean | undefined>>;
      };
      readonly overrides?: {
        readonly enabled?: Readonly<Record<string, boolean | undefined>>;
      };
    };
    validateEditorOptions(options);
    const basePlugins = options.plugins ?? [];
    const navDisabled =
      options.navigationFeedback === false ||
      options.override?.enabled?.navigation_feedback === false ||
      options.overrides?.enabled?.navigation_feedback === false;
    if (
      !navDisabled &&
      !hasExplicitPluginKey(basePlugins, 'navigation_feedback')
    ) {
      resolvedKitOrOptions = Object.create(options, {
        plugins: { value: [...basePlugins, NavigationFeedbackPlugin] },
      });
    }
  }
  const ed = createRootEditor(
    resolvedKitOrOptions,
    initialValue,
    opts
  ) as Editor;
  editorProviders.set(ed, ScopedEditorRoot);
  return installAnchorCommitTracking(ed, ed);
}

/** Creates and memoizes a React Plate editor instance across renders. */
export function useCreateEditor<_V = any>(
  options: CreateEditorOptions = {},
  deps: readonly unknown[] = []
): Editor {
  validateEditorOptions(options);
  const { id } = options;
  const userKey = options.userId || 'local';
  const editor = useMemo(
    () =>
      createEditor(
        Object.create(options, {
          id: { value: id },
          userId: { value: userKey },
        })
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed by id, userId, and caller deps
    [id, userKey, ...deps]
  );

  // Stop new work immediately, but retain reads through child layout and passive cleanup.
  React.useInsertionEffect(
    () => () => {
      const controls = EDITOR_INTERNALS.get(editor);
      if (controls) controls.retiring = true;
      queueMicrotask(() => editor.destroy());
    },
    [editor]
  );

  return editor;
}
