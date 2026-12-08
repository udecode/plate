import { getPlateRuntime } from '../../internal/plugin/compilePlateModel';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import type {
  AnyBasePluginPortal,
  AnyPluginBase,
  BasePluginInput,
  Editor,
} from '../../lib';
import { withPlateFormatCompilation } from '../../lib/editor/withPlite';
import {
  getStaticViewState,
  type StaticDrawnFeature,
  type StaticPresentationPeers,
  updateStaticViewState,
} from './staticViewState.internal';

export type { StaticPresentationPeers };

type StaticSlot = 'afterNodeChildren' | 'wrapNode' | 'wrapNodeChildren';

const COMPILED = new WeakMap<
  object,
  Readonly<{
    peers: StaticPresentationPeers;
    plugins: readonly BasePluginInput[];
  }>
>();

export const compileStaticPresentationPeers = (
  plugins: readonly BasePluginInput[]
): StaticPresentationPeers => {
  if (!Array.isArray(plugins)) {
    throw new TypeError('Static presentation requires a plugins array.');
  }

  const compiled = COMPILED.get(plugins);

  if (
    compiled?.plugins.length === plugins.length &&
    compiled.plugins.every((plugin, index) => plugin === plugins[index])
  ) {
    return compiled.peers;
  }

  const peers = withPlateFormatCompilation(
    { plugins },
    ({ editor }) => getPlateRuntime(editor).plugins
  );

  COMPILED.set(plugins, { peers, plugins: [...plugins] });

  return peers;
};

/**
 * Returns the map that rendering fills from the name of each plugin whose
 * drawing the presentation lacked to the features it lacked, render or slots.
 */
export const bindStaticPresentation = (
  editor: Editor,
  {
    plugins,
  }: Readonly<{
    plugins?: readonly BasePluginInput[];
  }>
): ReadonlyMap<string, ReadonlySet<StaticDrawnFeature>> => {
  const missing = new Map<string, Set<StaticDrawnFeature>>();

  if (plugins) {
    updateStaticViewState(editor, {
      presentation: {
        missing,
        peers: compileStaticPresentationPeers(plugins),
      },
    });
  }

  return missing;
};

export const getStaticPresentationPeers = (editor: Editor) =>
  getStaticViewState(editor)?.presentation?.peers;
const hasStaticPresentation = (editor: Editor) =>
  !!getStaticViewState(editor)?.presentation?.peers;

type DrawnPlugin = AnyBasePluginPortal | AnyPluginBase;

const isComponent = (component: unknown) =>
  !!component && typeof component !== 'string';

const resolveDrawing = <T>(
  editor: Editor,
  plugin: DrawnPlugin,
  feature: StaticDrawnFeature,
  read: (plugin: DrawnPlugin) => T | null | undefined,
  readInstalled: (plugin: DrawnPlugin) => unknown = read
) => {
  if (isEditOnly(true, plugin, feature)) return undefined;
  const own = read(plugin) ?? undefined;
  const presentation = getStaticViewState(editor)?.presentation;

  if (!presentation?.peers) return own;
  const peer = presentation.peers[plugin.name];
  const drawing = peer ? (read(peer) ?? undefined) : undefined;

  if (drawing !== undefined) return drawing;
  if (!isComponent(readInstalled(plugin))) return own;
  presentation.missing.set(
    plugin.name,
    (presentation.missing.get(plugin.name) ?? new Set()).add(feature)
  );

  return undefined;
};

export const getStaticElementComponent = (
  editor: Editor,
  plugin: DrawnPlugin
) => resolveDrawing(editor, plugin, 'render', ({ component }) => component);

export const getStaticDomSpec = (editor: Editor, plugin: DrawnPlugin) => {
  if (isEditOnly(true, plugin, 'render')) return undefined;
  const presentation = getStaticViewState(editor)?.presentation;

  if (!presentation?.peers) {
    if (isComponent(plugin.component)) return undefined;

    return typeof plugin.render.domSpec === 'function'
      ? plugin.render.domSpec
      : undefined;
  }

  const peer = presentation.peers[plugin.name];

  if (peer) {
    if (isComponent(peer.component)) return undefined;
    if (peer.render.domSpec !== undefined) {
      return typeof peer.render.domSpec === 'function'
        ? peer.render.domSpec
        : undefined;
    }
  }

  if (isComponent(plugin.component)) return undefined;

  return typeof plugin.render.domSpec === 'function'
    ? plugin.render.domSpec
    : undefined;
};

export const getStaticMarkComponent = (
  editor: Editor,
  plugin: DrawnPlugin,
  placement: 'leaf' | 'text'
) =>
  resolveDrawing(editor, plugin, 'render', ({ component, render }) =>
    placement === 'text'
      ? component
      : (render.mark?.leafComponent ??
        (render.mark?.placement === 'text' ? undefined : component))
  );

/**
 * Wrapper slots (`wrapNode`, `wrapNodeChildren`) are invoked as plain
 * functions, so wrapper descriptors (`{ component, match }`) are skipped.
 * Unbound `afterNodeChildren` slots return functions and component objects
 * (such as `React.memo`) for JSX mounting unless the plugin is `editOnly`.
 * With a presentation, an installed `afterNodeChildren` component, memo
 * included, is reported missing when the presentation has no function for it;
 * an installed wrapper in another shape is editing UI and is not reported.
 */
export const getStaticSlot = (
  editor: Editor,
  plugin: DrawnPlugin,
  slot: StaticSlot
) => {
  const readFunction = ({ slots }: DrawnPlugin) => {
    const drawing = slots[slot];

    return typeof drawing === 'function' ? drawing : undefined;
  };

  if (slot === 'afterNodeChildren' && !hasStaticPresentation(editor)) {
    return isEditOnly(true, plugin, 'slots')
      ? undefined
      : (plugin.slots.afterNodeChildren ?? undefined);
  }

  return resolveDrawing(
    editor,
    plugin,
    'slots',
    readFunction,
    slot === 'afterNodeChildren'
      ? ({ slots }) => slots.afterNodeChildren
      : readFunction
  );
};
