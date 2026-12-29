import {
  childrenGet,
  type Descendant,
  type Editor,
  type NodeKey,
  nodeKey,
} from '../core';
import { getOrInit } from '../core/plugin-utils';
import type { DOMSpec } from '../dom';
import { createRuntimeDecorateTextLeaf } from '../dom/decorations';
import { renderNodesBatchHtml } from '../html/engine/render';
import {
  hasAnyNodeWrappers,
  type ResolvedViewProps,
} from './plate-view-shared';
import {
  buildSharedWidgetHookPreds,
  computeWidgetTypes,
  hasDynamicWidgetPreds,
  type WidgetPredOpts,
} from './widget-map';
import type { BoundWidgetConfig } from './widgets';

/** Renders initial SSR editable HTML for `<PlateView>` hydration. */
export function renderInitialEditableHtml(
  editor: Editor,
  root: string | undefined,
  domSpec: DOMSpec | undefined,
  widgetMap: ReadonlyMap<string, BoundWidgetConfig<any>>,
  hydrationKeys: Map<string, NodeKey>,
  props: ResolvedViewProps,
  readOnly: boolean,
  decos: ReadonlySet<number> | undefined,
  hasPh: boolean
): { readonly __html: string } {
  const predOpts: WidgetPredOpts = {
    decos,
    hasPh,
    hasWrap: hasAnyNodeWrappers(editor),
    props,
  };
  const rtDeco = domSpec?.decorateTextLeaf
    ? undefined
    : createRuntimeDecorateTextLeaf(editor, root);
  const dynamic = hasDynamicWidgetPreds(editor, predOpts);
  const types = dynamic
    ? undefined
    : computeWidgetTypes(
        widgetMap,
        Boolean(props.tableView),
        editor,
        Boolean(props.hasNodeViewHost)
      );
  const preds = buildSharedWidgetHookPreds(
    editor,
    root,
    () => widgetMap,
    () => predOpts
  );
  const tokens = new Map<Descendant, string>();
  const hooks =
    widgetMap.size || dynamic
      ? {
          ...preds,
          externalTextLabels: props.externalTextLabels,
          hasWidgets: () => true,
          isWidgetElement: dynamic ? preds.isWidgetElement : undefined,
          widgetTypes: () => types,
        }
      : undefined;
  return {
    __html: renderNodesBatchHtml(
      childrenGet(editor, root),
      0,
      rtDeco ? { ...domSpec, decorateTextLeaf: rtDeco } : domSpec,
      hooks,
      (n) =>
        getOrInit(tokens, n, () => {
          const t = `ssr-${tokens.size}`;
          hydrationKeys.set(t, nodeKey(editor, n, root) ?? '0');
          return t;
        }),
      editor.state.schema,
      editor.state.plugins,
      readOnly,
      editor
    ),
  };
}
