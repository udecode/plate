import { useInsertionEffect, useMemo } from 'react';

import type {
  CompiledKit,
  Descendant,
  DocumentValue,
  Selection,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { registerViewFactory } from '../../core/service-registry';
import { installAnchorCommitTracking } from '../anchors/react/tracking';
import { createEditorView as createAuthoredEditorView } from '../authored/react/view';
import { NavigationFeedbackPlugin } from '../navigation/react/feedback';
import { createEditor as createRootEditor } from '../root/base';
import { editorProviders, isObj } from './dom-state';
import { ScopedEditorRoot } from './provider';
import type { Editor } from './types';

/** Configuration options accepted by createEditor and useCreateEditor. */
export interface CreateEditorOptions<_TValue = any, _TPlugins = any> {
  readonly id?: string;
  readonly initialSelection?: Selection | 'start' | 'end' | null;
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
  readonly lifecycleErrorSink?: (error: unknown) => void;
  readonly plugins?: readonly any[];
  readonly readOnly?: boolean;
  readonly selection?: Selection | null;
  readonly userId?: string;
  readonly value?: DocumentValue | readonly Descendant[];
  readonly [key: string]: unknown;
}

const hasPluginKey = (list: readonly unknown[], target: string): boolean =>
  list.some((item) =>
    Array.isArray(item)
      ? hasPluginKey(item, target)
      : (item as { handle?: { key?: string }; key?: string } | null)?.handle
          ?.key === target || (item as { key?: string } | null)?.key === target
  );

const flattenOptions = (
  options: Record<string, unknown>,
  overrides: Record<string, unknown>
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const k in options) if (!(k in overrides)) out[k] = options[k];
  return Object.assign(out, overrides);
};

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

type CreateOpts = {
  readonly id?: string;
  readonly readOnly?: boolean;
  readonly userId?: string;
};

/** Creates a React-ready Plate editor instance from a compiled kit or options object. */
export function createEditor<const P extends readonly unknown[]>(
  options: CreateEditorOptions & { readonly plugins: P }
): import('../root/editor').EditorWithPlugins<P>;
export function createEditor(
  kitOrOptions?: CompiledKit | CreateEditorOptions,
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: CreateOpts
): Editor;
export function createEditor(
  kitOrOptions: CompiledKit | CreateEditorOptions = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: CreateOpts
): Editor {
  let resolved = kitOrOptions;
  if (!(isObj(kitOrOptions) && 'pluginsOrdered' in kitOrOptions)) {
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
    if (!navDisabled && !hasPluginKey(basePlugins, 'navigation_feedback')) {
      resolved = flattenOptions(options, {
        plugins: [...basePlugins, NavigationFeedbackPlugin],
      });
    } else if (Object.getPrototypeOf(options) !== Object.prototype) {
      resolved = flattenOptions(options, {});
    }
  }
  registerViewFactory(createAuthoredEditorView as any, 3);
  const ed = createRootEditor(resolved, initialValue, opts) as Editor;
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
    () => createEditor(flattenOptions(options, { id, userId: userKey })),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed by id, userId, and caller deps
    [id, userKey, ...deps]
  );

  // Stop new work immediately, but retain reads through child layout and passive cleanup.
  useInsertionEffect(
    () => () => {
      const controls = EDITOR_INTERNALS.get(editor);
      if (controls) controls.retiring = true;
      queueMicrotask(() => editor.destroy());
    },
    [editor]
  );
  return editor;
}
