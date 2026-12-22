import {
  definePlugin as _defineCorePlugin,
  type ElementNode,
  selectionRoot as plateSelectionRoot,
} from '../../core';
import { writableFormatTarget } from './selection';

type PageFlowTargetOptions = {
  readonly at?: any;
  readonly mode?: 'all' | 'highest' | 'lowest';
};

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

/** Core plugin for pagination flow properties such as keep-with-next and page breaks. */
export const BasePageFlowPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => {
      const writeProps = (
        patch: Readonly<Record<string, boolean | undefined>>,
        opts?: PageFlowTargetOptions
      ): boolean => {
        let changed = false;
        const committed = editor.tx((tx) => {
          const root = resolvePageFlowRoot(
            opts?.at,
            plateSelectionRoot(tx.selection())
          );
          const blocks = tx.nodes.blocks({
            ...(opts?.at !== undefined ? { at: opts.at } : {}),
            mode: opts?.mode ?? 'lowest',
            ...(root !== undefined ? { root } : {}),
          });
          const doc = tx.getValue();
          for (const [, path] of blocks) {
            if (!writableFormatTarget(editor, doc, path, root)) continue;
            tx.setNodeProps(path, patch, root);
            changed = true;
          }
        });
        return changed && committed !== null;
      };
      const setProp = (
        prop:
          | 'keepLinesTogether'
          | 'keepWithNext'
          | 'pageBreakAfter'
          | 'pageBreakBefore'
          | 'widowControl',
        value: boolean | null,
        opts?: PageFlowTargetOptions
      ): boolean =>
        writeProps({ [prop]: value === null ? undefined : value }, opts);
      return {
        clearPageFlow: (opts?: PageFlowTargetOptions) =>
          writeProps(
            {
              keepLinesTogether: undefined,
              keepWithNext: undefined,
              pageBreakAfter: undefined,
              pageBreakBefore: undefined,
              widowControl: undefined,
            },
            opts
          ),
        setKeepLinesTogether: (
          keepLinesTogether: boolean | null,
          opts?: PageFlowTargetOptions
        ) => setProp('keepLinesTogether', keepLinesTogether, opts),
        setKeepWithNext: (
          keepWithNext: boolean | null,
          opts?: PageFlowTargetOptions
        ) => setProp('keepWithNext', keepWithNext, opts),
        setPageBreakAfter: (
          pageBreakAfter: boolean | null,
          opts?: PageFlowTargetOptions
        ) => setProp('pageBreakAfter', pageBreakAfter, opts),
        setPageBreakBefore: (
          pageBreakBefore: boolean | null,
          opts?: PageFlowTargetOptions
        ) => setProp('pageBreakBefore', pageBreakBefore, opts),
        setWidowControl: (
          widowControl: boolean | null,
          opts?: PageFlowTargetOptions
        ) => setProp('widowControl', widowControl, opts),
      };
    },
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
    key: 'pageFlow',
    schema: {
      properties: {
        keepLinesTogether: { kind: 'boolean' },
        keepWithNext: { kind: 'boolean' },
        pageBreakAfter: { kind: 'boolean' },
        pageBreakBefore: { kind: 'boolean' },
        widowControl: { kind: 'boolean' },
      },
    },
    options: {
      keepLinesTogether: false,
      keepWithNext: false,
      pageBreakAfter: false,
      pageBreakBefore: false,
      widowControl: false,
    },
    read: ({ editor }) => {
      const readBlock = () => {
        const sel = editor.read.selection();
        const root = plateSelectionRoot(sel);
        const blocks = editor.read.nodes.blocks({
          ...(sel ? { at: sel } : {}),
          mode: 'lowest',
          ...(root !== undefined ? { root } : {}),
        });
        return blocks[0]?.[0] as Record<string, unknown> | undefined;
      };
      return {
        flow: () => {
          const b = readBlock();
          return {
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
        },
        keepLinesTogether: () => Boolean(readBlock()?.keepLinesTogether),
        keepWithNext: () => Boolean(readBlock()?.keepWithNext),
        pageBreakAfter: () => Boolean(readBlock()?.pageBreakAfter),
        pageBreakBefore: () => Boolean(readBlock()?.pageBreakBefore),
        widowControl: () => Boolean(readBlock()?.widowControl),
      };
    },
  });
