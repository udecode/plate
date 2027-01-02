import {
  blockOf,
  blocksIn,
  definePlugin,
  type Editor,
  elementOf,
  inject,
  type NodeKey,
  schemaContribution,
  setProps,
  type Span,
  type Transaction,
} from '../../core';
import { runBlockUpdate } from '../basic/block-utils';
import { isBlockWritable } from './selection';

/** Target location options for pagination flow property mutations. */
export type PageFlowTargetOptions = {
  readonly at?: NodeKey | Span;
  readonly mode?: 'all' | 'highest' | 'lowest';
};

/** Pagination flow flags read from the active block. */
export interface PageFlowReadValue {
  readonly columnBreakBefore?: boolean;
  readonly keepLinesTogether?: boolean;
  readonly keepWithNext?: boolean;
  readonly pageBreakAfter?: boolean;
  readonly pageBreakBefore?: boolean;
  readonly widowControl?: boolean;
}

const FLOW_KEYS = [
  'columnBreakBefore',
  'keepLinesTogether',
  'keepWithNext',
  'pageBreakAfter',
  'pageBreakBefore',
  'widowControl',
] as const;
type FlowKey = (typeof FLOW_KEYS)[number];
const FLOW_ATTRS: ReadonlyArray<readonly [FlowKey, string]> = [
  ['columnBreakBefore', 'data-editor-column-break-before'],
  ['keepLinesTogether', 'data-editor-keep-lines-together'],
  ['keepWithNext', 'data-editor-keep-with-next'],
  ['pageBreakAfter', 'data-page-break-after'],
  ['pageBreakBefore', 'data-editor-page-break-before'],
  ['widowControl', 'data-editor-widow-control'],
];

const writePageFlowProps = (
  target: Editor | Transaction,
  patch: Readonly<Record<string, boolean | null>>,
  opts?: PageFlowTargetOptions
): boolean =>
  runBlockUpdate(target, (tx, editor) => {
    const block = typeof opts?.at === 'string' ? elementOf(tx, opts.at) : null;
    const blocks =
      typeof opts?.at === 'string'
        ? block
          ? [block]
          : []
        : blocksIn(tx, opts?.at);
    let changed = false;
    for (const item of blocks) {
      if (!isBlockWritable(item, editor)) continue;
      setProps(tx, item.key, patch);
      changed = true;
    }
    return changed;
  });

const setPageFlowProp = (
  target: Editor | Transaction,
  prop: FlowKey,
  value: boolean | null,
  opts?: PageFlowTargetOptions
): boolean => writePageFlowProps(target, { [prop]: value }, opts);

const readActivePageFlowBlock = (
  editor: Editor
): Readonly<Record<string, unknown>> | undefined => blockOf(editor)?.node;

/** Clears all pagination flow properties on the targeted or selected blocks of `target`. */
export const pageFlowClear = (
  target: Editor | Transaction,
  opts?: PageFlowTargetOptions
): boolean =>
  writePageFlowProps(
    target,
    Object.fromEntries(FLOW_KEYS.map((key) => [key, null])),
    opts
  );

/** Sets or clears `columnBreakBefore` on the targeted or selected blocks of `target`. */
export const pageFlowSetColumnBreakBefore = (
  target: Editor | Transaction,
  columnBreakBefore: boolean | null,
  opts?: PageFlowTargetOptions
): boolean =>
  setPageFlowProp(target, 'columnBreakBefore', columnBreakBefore, opts);

/** Sets or clears `keepLinesTogether` on the targeted or selected blocks of `target`. */
export const pageFlowSetKeepLinesTogether = (
  target: Editor | Transaction,
  keepLinesTogether: boolean | null,
  opts?: PageFlowTargetOptions
): boolean =>
  setPageFlowProp(target, 'keepLinesTogether', keepLinesTogether, opts);

/** Sets or clears `keepWithNext` on the targeted or selected blocks of `target`. */
export const pageFlowSetKeepWithNext = (
  target: Editor | Transaction,
  keepWithNext: boolean | null,
  opts?: PageFlowTargetOptions
): boolean => setPageFlowProp(target, 'keepWithNext', keepWithNext, opts);

/** Sets or clears `pageBreakAfter` on the targeted or selected blocks of `target`. */
export const pageFlowSetPageBreakAfter = (
  target: Editor | Transaction,
  pageBreakAfter: boolean | null,
  opts?: PageFlowTargetOptions
): boolean => setPageFlowProp(target, 'pageBreakAfter', pageBreakAfter, opts);

/** Sets or clears `pageBreakBefore` on the targeted or selected blocks of `target`. */
export const pageFlowSetPageBreakBefore = (
  target: Editor | Transaction,
  pageBreakBefore: boolean | null,
  opts?: PageFlowTargetOptions
): boolean => setPageFlowProp(target, 'pageBreakBefore', pageBreakBefore, opts);

/** Sets or clears `widowControl` on the targeted or selected blocks of `target`. */
export const pageFlowSetWidowControl = (
  target: Editor | Transaction,
  widowControl: boolean | null,
  opts?: PageFlowTargetOptions
): boolean => setPageFlowProp(target, 'widowControl', widowControl, opts);

/** Reads all active pagination flow properties from the current selection block on `editor`. */
export const pageFlowRead = (editor: Editor): PageFlowReadValue => {
  const b = readActivePageFlowBlock(editor);
  const out: Record<string, boolean> = {};
  for (const key of FLOW_KEYS) {
    if (typeof b?.[key] === 'boolean') out[key] = b[key];
  }
  return out;
};

/** Returns whether `columnBreakBefore` is enabled on the current block of `editor`. */
export const pageFlowColumnBreakBefore = (editor: Editor): boolean =>
  Boolean(readActivePageFlowBlock(editor)?.columnBreakBefore);

/** Returns whether `keepLinesTogether` is enabled on the current block of `editor`. */
export const pageFlowKeepLinesTogether = (editor: Editor): boolean =>
  Boolean(readActivePageFlowBlock(editor)?.keepLinesTogether);

/** Returns whether `keepWithNext` is enabled on the current block of `editor`. */
export const pageFlowKeepWithNext = (editor: Editor): boolean =>
  Boolean(readActivePageFlowBlock(editor)?.keepWithNext);

/** Returns whether `pageBreakAfter` is enabled on the current block of `editor`. */
export const pageFlowPageBreakAfter = (editor: Editor): boolean =>
  Boolean(readActivePageFlowBlock(editor)?.pageBreakAfter);

/** Returns whether `pageBreakBefore` is enabled on the current block of `editor`. */
export const pageFlowPageBreakBefore = (editor: Editor): boolean =>
  Boolean(readActivePageFlowBlock(editor)?.pageBreakBefore);

/** Returns whether `widowControl` is enabled on the current block of `editor` (defaults to `true`). */
export const pageFlowWidowControl = (editor: Editor): boolean =>
  readActivePageFlowBlock(editor)?.widowControl !== false;

/** Core plugin for pagination flow properties such as keep-with-next and page breaks. */
export const PageFlowPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      schemaContribution(
        {
          properties: Object.fromEntries(
            FLOW_KEYS.map((key) => [key, { kind: 'boolean' as const }])
          ),
        },
        'pageFlow'
      ),
      inject(
        (element) => {
          const attrs: Record<string, string> = {};
          const style: Record<string, string> = {};
          for (const [key, attr] of FLOW_ATTRS) {
            if (
              key === 'pageBreakAfter'
                ? element[key]
                : element[key] !== undefined
            ) {
              attrs[attr] = String(Boolean(element[key]));
            }
          }
          if (element.keepWithNext === true) style.breakAfter = 'avoid';
          if (!Object.keys(attrs).length && !Object.keys(style).length) {
            return null;
          }
          return {
            ...(Object.keys(attrs).length ? { attrs } : {}),
            ...(Object.keys(style).length ? { style } : {}),
          };
        },
        undefined,
        FLOW_KEYS
      ),
    ],
    key: 'pageFlow',
    options: Object.fromEntries(FLOW_KEYS.map((key) => [key, false])) as Record<
      FlowKey,
      boolean
    >,
  });
