import {
  createEditor,
  definePlugin,
  getLinkHref,
  type NodeJSON,
} from 'platejs';
import { mountEditor } from 'platejs/dom';
import { LockPlugin } from 'platejs/lock';
import { nodeView, Plate, PlateView, usePluginStore } from 'platejs/react';
import { renderStaticHtml } from 'platejs/static';

export type RegisterP0Case = (
  name: string,
  fn: () => Promise<void> | void
) => void;

export {
  createEditor,
  definePlugin,
  LockPlugin,
  mountEditor,
  nodeView,
  Plate,
  PlateView,
  renderStaticHtml,
  usePluginStore,
};

export const sanitizeUrl = (url: string): string | null =>
  getLinkHref(url) ?? null;

export const p = (text: string): NodeJSON => ({
  children: [{ text }],
  type: 'paragraph',
});

export const mustPoint = <
  D extends {
    point(
      path: readonly number[],
      offset: number,
      root?: string
    ): {
      readonly pos: number;
      readonly root?: string;
      readonly assoc: -1 | 1;
    } | null;
  },
>(
  doc: D,
  path: readonly number[],
  offset: number,
  root?: string
) => {
  const pt = doc.point(path, offset, root);
  if (!pt) {
    throw new Error(`Missing point at [${path.join(',')}]:${offset}`);
  }
  return pt;
};

export const jsScheme = 'javascript';
