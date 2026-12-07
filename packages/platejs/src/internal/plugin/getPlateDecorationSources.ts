import {
  type NodeEntry,
  type Decoration,
  type DecorationRefresh,
  type MarkDecoration,
  withDocumentViewRead,
} from '../../facade';
import type { Editor } from '../../lib/editor';
import { createPluginContext } from '../../lib/plugin/createPluginContext.internal';
import { failInvariant } from '../failInvariant';
import { mergePlateRenderedAttributes } from '../mergePlateRenderedAttributes';
import { getCompiledPlatePlugin, getPlateRuntime } from './compilePlateModel';

type PlateDecorationSource<TWidget = unknown> = Readonly<{
  id: string;
  observe?: (context: {
    editor?: object;
    refresh: (input: DecorationRefresh) => void;
  }) => () => void;
  read: (context: {
    editor?: object;
    entry: NodeEntry;
  }) => ReadonlyArray<Decoration<TWidget>>;
  static: boolean;
}>;

export const isMarkDecoration = <TWidget>(
  decoration: Decoration<TWidget>
): decoration is MarkDecoration =>
  !decoration.kind || decoration.kind === 'mark';

export const getPlateDecorationSources = <TWidget = unknown>(
  editor: Editor
): ReadonlyArray<PlateDecorationSource<TWidget>> =>
  getPlateRuntime(editor).pluginCache.decorate.map((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    const decorate =
      plugin.decorate ?? failInvariant('Expected value to be defined');
    const contextFor = (view: object = editor) =>
      createPluginContext(
        view as Editor,
        getCompiledPlatePlugin(view, name) ?? plugin
      );
    // A read runs once per node. Its context resolves the plugin context's
    // accessors once per view and published model instead of through the
    // context proxy on every property read.
    let readBase:
      | {
          context: object;
          reusable: { entry?: NodeEntry };
          reusableInUse: boolean;
          runtime: object;
          view: object;
        }
      | undefined;
    const readContextSlotFor = (view: object) => {
      const runtime = getPlateRuntime(view);

      if (readBase?.view === view && readBase.runtime === runtime) {
        return readBase;
      }

      const pluginContext = contextFor(view);
      // Another editor may not install this plugin, so its context keeps
      // resolving lazily through the proxy.
      const context: object =
        runtime === getPlateRuntime(editor)
          ? Object.fromEntries(
              Reflect.ownKeys(pluginContext).map((key) => [
                key,
                Reflect.get(pluginContext, key),
              ])
            )
          : pluginContext;

      readBase = {
        context,
        reusable: Object.create(context) as { entry?: NodeEntry },
        reusableInUse: false,
        runtime,
        view,
      };

      return readBase;
    };
    const { attributes, observe } = decorate;

    return {
      id: name,
      static: decorate.static !== false,
      ...(observe
        ? {
            observe: ({ editor: view, refresh }) =>
              Reflect.apply(observe, undefined, [
                Object.assign(Object.create(contextFor(view)), { refresh }),
              ]),
          }
        : {}),
      read: ({ editor: view = editor, entry }) => {
        const slot = readContextSlotFor(view);
        const reuse = !slot.reusableInUse;
        const context = reuse
          ? slot.reusable
          : (Object.create(slot.context) as { entry?: NodeEntry });

        context.entry = entry;
        if (reuse) slot.reusableInUse = true;

        try {
          // Attribute callbacks read the same document as `read`, so they run
          // under the same guard.
          return withDocumentViewRead(view as Editor, () => {
            const decorations: ReadonlyArray<Decoration<TWidget>> =
              Reflect.apply(decorate.read, undefined, [context]);

            if (!attributes || decorations.length === 0) return decorations;

            return decorations.map((decoration) => {
              if (decoration.kind && decoration.kind !== 'mark') {
                return decoration;
              }

              return {
                ...decoration,
                attributes: mergePlateRenderedAttributes(
                  decoration.attributes,
                  typeof attributes === 'function'
                    ? attributes({
                        __proto__: slot.context,
                        decoration,
                        entry,
                      } as never)
                    : attributes
                ),
              };
            });
          });
        } finally {
          if (reuse) {
            context.entry = undefined;
            slot.reusableInUse = false;
          }
        }
      },
    };
  });
