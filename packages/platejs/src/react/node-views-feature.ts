import { createElement } from 'react';

import { editableChromeAdapter } from './editable-chrome';
import { ensureConfiguredBridge } from './legacy-configured';
import {
  buildNativeLeafSpecFn,
  hasReactMarks,
  ReactMarkPortals,
} from './marks';
import { nativeNodeViewHost } from './node-view';
import {
  createHiddenBoundaryRegistry,
  type RegistryWidgetAdapterOptions,
} from './plate-view-shared';
import type { ViewFeature } from './view-features';
import { attachViewInteractions } from './view-interactions';

const NOOP_MOUNT = () => () => {};

/**
 * View feature binding ad-hoc React node view components, `wrapNode` wrappers,
 * and `injectFacet` node props onto the unified native `nodeView` host.
 */
export function nodeViews(options?: RegistryWidgetAdapterOptions): ViewFeature {
  ensureConfiguredBridge();
  return {
    configure(ctx, editor) {
      if (ctx.portals.length || !hasReactMarks(editor.state.plugins)) return;
      const prev = ctx.leaf;
      ctx.leaf = buildNativeLeafSpecFn(editor, () => prev);
      ctx.portals.push(
        ({ editable, editor: ed, markHostStore, readOnly, root }) =>
          createElement(ReactMarkPortals, {
            editable,
            editor: ed,
            key: 'reg-marks',
            markHostStore,
            readOnly,
            root,
          })
      );
    },
    createHiddenBoundaryRegistry,
    mount: NOOP_MOUNT,
    mountOptions: {
      ...(options?.components ? { components: options.components } : {}),
      ...(options?.externalTextLabels
        ? { externalTextLabels: options.externalTextLabels }
        : {}),
      editableChrome: editableChromeAdapter,
      interactions: attachViewInteractions,
      registry: nativeNodeViewHost,
    },
    name: 'nodeViews',
    optionsKey: 'default',
  };
}
