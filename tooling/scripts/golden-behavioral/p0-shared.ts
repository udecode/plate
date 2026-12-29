import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export type RegisterP0Case = (
  name: string,
  fn: () => Promise<void> | void
) => void;

const CWD = process.cwd();
const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs/package.json')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext/core/index.ts'));
const vnextBase = isFinal
  ? resolve(CWD, 'packages/platejs/src')
  : resolve(CWD, 'packages/platejs/src/vnext');

const core = await import(resolve(vnextBase, 'core/index.ts'));
const renderSpec = await import(resolve(vnextBase, 'core/render-spec.ts'));
const history = await import(resolve(vnextBase, 'history/index.ts'));
const dom = await import(resolve(vnextBase, 'dom/index.ts'));
const domCreateDom = await import(resolve(vnextBase, 'dom/create-dom.ts'));
const domHtmlRender = await import(resolve(vnextBase, 'html/engine/render.ts'));
const domHighlights = await import(resolve(vnextBase, 'dom/decorations.ts'));
const react = await import(resolve(vnextBase, 'react/index.ts'));
const staticMod = await import(resolve(vnextBase, 'static/index.ts'));
const lockMod = await import(resolve(vnextBase, 'features/lock/index.ts'));

export const {
  cloneValue,
  createDocumentSession,
  createEditor,
  definePlugin,
  extractSlice,
  HistoryReplayPort,
  HOOK_BEFORE_COMMIT,
  transformTextSplice,
} = core;

export const { sanitizeUrl } = renderSpec;

export const { HistoryPlugin } = history;

export const { mountEditor } = dom;
export const { createBlockElement } = domCreateDom;
export const { renderNodesBatchHtml } = domHtmlRender;
export const { createHighlightDecorationDriver } = domHighlights;

export const {
  bindWidget,
  getBoundWidget,
  getBoundWidgetMap,
  Plate,
  PlateView,
  usePluginState,
} = react;

export const { renderStaticHtml } = staticMod;
export const { LockPlugin } = lockMod;

export const p = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

export const jsScheme = 'javascript';
