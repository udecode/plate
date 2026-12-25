import { useInsertionEffect, useMemo } from 'react';

import type { CreateEditorOptions as CoreCreateEditorOptions } from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import { wrapViewAttributes } from '../../../react/attributes';
import {
  editorProviders,
  viewAttributeWrappers,
} from '../../../react/dom-state';
import type { Editor } from '../../../react/types';
import { installAnchorCommitTracking } from '../../anchors/react/tracking';
import { NavigationFeedbackPlugin } from '../../navigation/react/feedback';
import { createEditor as createRootEditor } from '../../root/base';
import { ScopedEditorRoot } from './scoped-root';

/** Configuration options accepted by createEditor and useCreateEditor. */
export interface CreateEditorOptions<_TValue = any, _TPlugins = any> {
  readonly id?: string;
  readonly initialSelection?: CoreCreateEditorOptions['initialSelection'];
  readonly initialValue?: CoreCreateEditorOptions['initialValue'];
  readonly lifecycleErrorSink?: CoreCreateEditorOptions['lifecycleErrorSink'];
  readonly plugins?: readonly any[];
  readonly readOnly?: boolean;
  readonly selection?: CoreCreateEditorOptions['selection'];
  readonly userId?: string;
  readonly value?: CoreCreateEditorOptions['value'];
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

/** Creates a React-ready Plate editor instance configured with unified AX `plugins`. */
export function createEditor(options: CreateEditorOptions = {}): Editor {
  const opts = options as CreateEditorOptions & {
    readonly navigationFeedback?: boolean;
    readonly override?: {
      readonly enabled?: Readonly<Record<string, boolean | undefined>>;
    };
    readonly overrides?: {
      readonly enabled?: Readonly<Record<string, boolean | undefined>>;
    };
  };
  validateEditorOptions(opts);
  const basePlugins = opts.plugins ?? [];
  const navDisabled =
    opts.navigationFeedback === false ||
    opts.override?.enabled?.navigation_feedback === false ||
    opts.overrides?.enabled?.navigation_feedback === false;
  let resolved: CoreCreateEditorOptions = opts as CoreCreateEditorOptions;
  if (!navDisabled && !hasPluginKey(basePlugins, 'navigation_feedback')) {
    resolved = flattenOptions(opts, {
      plugins: [...basePlugins, NavigationFeedbackPlugin],
    });
  } else if (Object.getPrototypeOf(opts) !== Object.prototype) {
    resolved = flattenOptions(opts, {});
  }
  const ed = createRootEditor(resolved);
  editorProviders.set(ed, ScopedEditorRoot);
  viewAttributeWrappers.set(ed, wrapViewAttributes);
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
