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

const writePageFlowProps = (
  target: Editor | Transaction,
  patch: Readonly<Record<string, boolean | null>>,
  opts?: PageFlowTargetOptions
): boolean =>
  runBlockUpdate(target, (tx, editor) => {
    const blocks =
      typeof opts?.at === 'string'
        ? (() => {
            const b = elementOf(tx, opts.at);
            return b ? [b] : [];
          })()
        : blocksIn(tx, opts?.at);
    let changed = false;
    for (const block of blocks) {
      if (!isBlockWritable(block, editor)) continue;
      setProps(tx, block.key, patch);
      changed = true;
    }
    return changed;
  });

const setPageFlowProp = (
  target: Editor | Transaction,
  prop:
    | 'columnBreakBefore'
    | 'keepLinesTogether'
    | 'keepWithNext'
    | 'pageBreakAfter'
    | 'pageBreakBefore'
    | 'widowControl',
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
    {
      columnBreakBefore: null,
      keepLinesTogether: null,
      keepWithNext: null,
      pageBreakAfter: null,
      pageBreakBefore: null,
      widowControl: null,
    },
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
  return {
    ...(typeof b?.columnBreakBefore === 'boolean'
      ? { columnBreakBefore: b.columnBreakBefore }
      : {}),
    ...(typeof b?.keepLinesTogether === 'boolean'
      ? { keepLinesTogether: b.keepLinesTogether }
      : {}),
    ...(typeof b?.keepWithNext === 'boolean'
      ? { keepWithNext: b.keepWithNext }
      : {}),
    ...(typeof b?.pageBreakAfter === 'boolean'
      ? { pageBreakAfter: b.pageBreakAfter }
      : {}),
    ...(typeof b?.pageBreakBefore === 'boolean'
      ? { pageBreakBefore: b.pageBreakBefore }
      : {}),
    ...(typeof b?.widowControl === 'boolean'
      ? { widowControl: b.widowControl }
      : {}),
  };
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
          properties: {
            columnBreakBefore: { kind: 'boolean' },
            keepLinesTogether: { kind: 'boolean' },
            keepWithNext: { kind: 'boolean' },
            pageBreakAfter: { kind: 'boolean' },
            pageBreakBefore: { kind: 'boolean' },
            widowControl: { kind: 'boolean' },
          },
        },
        'pageFlow'
      ),
      inject((element) => {
        const attrs: Record<string, string> = {};
        const style: Record<string, string> = {};
        if (element.columnBreakBefore !== undefined) {
          attrs['data-editor-column-break-before'] = String(
            Boolean(element.columnBreakBefore)
          );
        }
        if (element.keepLinesTogether !== undefined) {
          attrs['data-editor-keep-lines-together'] = String(
            Boolean(element.keepLinesTogether)
          );
        }
        if (element.keepWithNext !== undefined) {
          attrs['data-editor-keep-with-next'] = String(
            Boolean(element.keepWithNext)
          );
          if (element.keepWithNext === true) {
            style.breakAfter = 'avoid';
          }
        }
        if (element.pageBreakAfter) {
          attrs['data-page-break-after'] = 'true';
        }
        if (element.pageBreakBefore !== undefined) {
          attrs['data-editor-page-break-before'] = String(
            Boolean(element.pageBreakBefore)
          );
        }
        if (element.widowControl !== undefined) {
          attrs['data-editor-widow-control'] = String(
            Boolean(element.widowControl)
          );
        }
        if (
          Object.keys(attrs).length === 0 &&
          Object.keys(style).length === 0
        ) {
          return null;
        }
        return {
          ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
          ...(Object.keys(style).length > 0 ? { style } : {}),
        };
      }),
    ],
    key: 'pageFlow',
    options: {
      columnBreakBefore: false,
      keepLinesTogether: false,
      keepWithNext: false,
      pageBreakAfter: false,
      pageBreakBefore: false,
      widowControl: false,
    },
  });
