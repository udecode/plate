import React from 'react';
import type { Root } from 'react-dom/client';

import {
  createEditor,
  ParagraphPlugin,
} from '../../../packages/platejs/src/subpaths/root';

export const { act } = React;

export type TraceSnapshot = boolean | number | string;

export type TraceProjectionKind =
  | 'boolean-inverted-ce'
  | 'double-string'
  | 'identity-string';

export interface TraceRow {
  readonly gap: readonly unknown[];
  readonly kind: 'drained' | 'frame';
  readonly snapshot: TraceSnapshot;
  readonly snapshots: readonly TraceSnapshot[];
  readonly text: string;
}

export interface StoreTraceRecord {
  readonly artifact: string;
  readonly id: string;
  readonly projection: TraceProjectionKind;
  readonly rows: readonly TraceRow[];
}

export interface InvariantResult {
  readonly detail: string;
  readonly elapsedMs: number;
  readonly id: string;
  readonly name: string;
  readonly pass: boolean;
}

export const makeContainer = () => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
};

export const cleanupRoot = (
  root: Root | null,
  container: HTMLElement | null
) => {
  if (root) {
    act(() => {
      root.unmount();
    });
  }
  container?.remove();
};

export const createParagraphEditor = (
  text = 'hello',
  extra?: Parameters<typeof createEditor>[0]
) =>
  createEditor({
    initialValue: [{ children: [{ text }], type: 'paragraph' }],
    plugins: [ParagraphPlugin],
    ...extra,
  });

export const recordDrained = (
  rows: TraceRow[],
  snapshot: TraceSnapshot,
  text: string
) => {
  rows.push({
    gap: [],
    kind: 'drained',
    snapshot,
    snapshots: [snapshot],
    text,
  });
};

export const strProp = (value: unknown): string =>
  typeof value === 'string' ? value : '';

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

export const waitMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};
