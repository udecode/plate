import {
  definePlugin,
  type Editor,
  type ElementNode,
  injectFacet,
  nodesBlocks,
  nodesSet,
  provide,
  schemaContribution,
  selectionGet,
  selectionRoot as plateSelectionRoot,
  type Transaction,
} from '../../core';
import { runBlockUpdate } from '../basic/block-utils';
import { writableFormatTarget } from './selection';

/** Target location options for pagination flow property mutations. */
export type PageFlowTargetOptions = {
  readonly at?: unknown;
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

const resolvePageFlowRoot = (
  at: unknown,
  selectionRoot: string | undefined
): string | undefined => {
  if (
    at &&
    typeof at === 'object' &&
    'root' in at &&
    typeof (at as { readonly root?: unknown }).root === 'string'
  ) {
    return (at as { readonly root: string }).root;
  }
  return selectionRoot;
};

const writePageFlowProps = (
  target: Editor | Transaction,
  patch: Readonly<Record<string, boolean | undefined>>,
  opts?: PageFlowTargetOptions
): boolean =>
  runBlockUpdate(target, (tx, editor) => {
    let changed = false;
    const root = resolvePageFlowRoot(
      opts?.at,
      plateSelectionRoot(tx.selection())
    );
    const blocks = nodesBlocks(tx, {
      ...(opts?.at !== undefined ? { at: opts.at as any } : {}),
      mode: opts?.mode ?? 'lowest',
      ...(root !== undefined ? { root } : {}),
    });
    const doc = tx.getValue();
    for (const [, path] of blocks) {
      if (!writableFormatTarget(editor, doc, path, root)) continue;
      nodesSet(tx, patch, { at: path, root });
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
): boolean =>
  writePageFlowProps(
    target,
    { [prop]: value === null ? undefined : value },
    opts
  );

const readActivePageFlowBlock = (
  editor: Editor
): Record<string, unknown> | undefined => {
  const sel = selectionGet(editor);
  const root = plateSelectionRoot(sel);
  const blocks = nodesBlocks(editor, {
    ...(sel ? { at: sel } : {}),
    mode: 'lowest',
    ...(root !== undefined ? { root } : {}),
  });
  return blocks[0]?.[0];
};

/** Clears all pagination flow properties on the targeted or selected blocks of `target`. */
export const pageFlowClear = (
  target: Editor | Transaction,
  opts?: PageFlowTargetOptions
): boolean =>
  writePageFlowProps(
    target,
    {
      columnBreakBefore: undefined,
      keepLinesTogether: undefined,
      keepWithNext: undefined,
      pageBreakAfter: undefined,
      pageBreakBefore: undefined,
      widowControl: undefined,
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
    build: ({ options }) => [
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
      provide(injectFacet, {
        inject: {
          nodeProps: {
            transformProps: ({
              element,
              props,
            }: {
              readonly element?: ElementNode;
              readonly props?: { readonly style?: Record<string, unknown> };
            }) => {
              if (!element) return undefined;
              const out: Record<string, unknown> = {};
              if (element.columnBreakBefore !== undefined) {
                out['data-editor-column-break-before'] =
                  typeof element.columnBreakBefore === 'boolean' ||
                  typeof element.columnBreakBefore === 'number' ||
                  typeof element.columnBreakBefore === 'string'
                    ? String(element.columnBreakBefore)
                    : String(Boolean(element.columnBreakBefore));
              }
              if (element.keepLinesTogether !== undefined) {
                out['data-editor-keep-lines-together'] =
                  typeof element.keepLinesTogether === 'boolean' ||
                  typeof element.keepLinesTogether === 'number' ||
                  typeof element.keepLinesTogether === 'string'
                    ? String(element.keepLinesTogether)
                    : String(Boolean(element.keepLinesTogether));
              }
              if (element.keepWithNext !== undefined) {
                out['data-editor-keep-with-next'] =
                  typeof element.keepWithNext === 'boolean' ||
                  typeof element.keepWithNext === 'number' ||
                  typeof element.keepWithNext === 'string'
                    ? String(element.keepWithNext)
                    : String(Boolean(element.keepWithNext));
                if (element.keepWithNext === true) {
                  out.style = {
                    ...props?.style,
                    breakAfter: 'avoid',
                  };
                }
              }
              if (element.pageBreakAfter) {
                out['data-page-break-after'] = 'true';
              }
              if (element.pageBreakBefore !== undefined) {
                out['data-editor-page-break-before'] =
                  typeof element.pageBreakBefore === 'boolean' ||
                  typeof element.pageBreakBefore === 'number' ||
                  typeof element.pageBreakBefore === 'string'
                    ? String(element.pageBreakBefore)
                    : String(Boolean(element.pageBreakBefore));
              }
              if (element.widowControl !== undefined) {
                out['data-editor-widow-control'] =
                  typeof element.widowControl === 'boolean' ||
                  typeof element.widowControl === 'number' ||
                  typeof element.widowControl === 'string'
                    ? String(element.widowControl)
                    : String(Boolean(element.widowControl));
              }
              return Object.keys(out).length > 0 ? out : undefined;
            },
          },
        },
        options,
        pluginKey: 'pageFlow',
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
