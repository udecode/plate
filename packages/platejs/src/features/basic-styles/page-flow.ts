import {
  definePlugin as _defineCorePlugin,
  type ElementNode,
  type DOMElementSpecHint,
} from '../../core';

/** Core plugin for pagination flow properties such as keep-with-next and page breaks. */
export const BasePageFlowPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => {
      const setProp = (
        prop:
          | 'keepLinesTogether'
          | 'keepWithNext'
          | 'pageBreakAfter'
          | 'pageBreakBefore'
          | 'widowControl',
        value: boolean | null,
        opts?: {
          readonly at?: any;
          readonly mode?: 'all' | 'highest' | 'lowest';
        }
      ): boolean => {
        let changed = false;
        editor.tx((tx) => {
          const blocks = tx.nodes.blocks({
            ...(opts?.at !== undefined ? { at: opts.at } : {}),
            mode: opts?.mode ?? 'lowest',
          });
          for (const [, path] of blocks) {
            tx.setNodeProps(
              path,
              { [prop]: value === null ? undefined : value },
              tx.selection()?.root
            );
            changed = true;
          }
        });
        return changed;
      };
      return {
        clearPageFlow: (opts?: {
          readonly at?: any;
          readonly mode?: 'all' | 'highest' | 'lowest';
        }) => {
          let changed = false;
          editor.tx((tx) => {
            const blocks = tx.nodes.blocks({
              ...(opts?.at !== undefined ? { at: opts.at } : {}),
              mode: opts?.mode ?? 'lowest',
            });
            for (const [, path] of blocks) {
              tx.setNodeProps(
                path,
                {
                  keepLinesTogether: undefined,
                  keepWithNext: undefined,
                  pageBreakAfter: undefined,
                  pageBreakBefore: undefined,
                  widowControl: undefined,
                },
                tx.selection()?.root
              );
              changed = true;
            }
          });
          return changed;
        },
        setKeepLinesTogether: (
          keepLinesTogether: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('keepLinesTogether', keepLinesTogether, opts),
        setKeepWithNext: (
          keepWithNext: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('keepWithNext', keepWithNext, opts),
        setPageBreakAfter: (
          pageBreakAfter: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('pageBreakAfter', pageBreakAfter, opts),
        setPageBreakBefore: (
          pageBreakBefore: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('pageBreakBefore', pageBreakBefore, opts),
        setWidowControl: (
          widowControl: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('widowControl', widowControl, opts),
      };
    },
    dom: {
      element: (el: ElementNode) => {
        const attrs: Record<string, string | undefined> = {};
        const style: Record<string, string> = {};
        if (el.keepLinesTogether !== undefined) {
          attrs['data-editor-keep-lines-together'] =
            typeof el.keepLinesTogether === 'boolean' ||
            typeof el.keepLinesTogether === 'number' ||
            typeof el.keepLinesTogether === 'string'
              ? String(el.keepLinesTogether)
              : String(Boolean(el.keepLinesTogether));
        }
        if (el.keepWithNext) {
          attrs['data-editor-keep-with-next'] = 'true';
          style.breakAfter = 'avoid';
        } else if (el.keepWithNext === false) {
          attrs['data-editor-keep-with-next'] = 'false';
        }
        if (el.pageBreakAfter) {
          attrs['data-page-break-after'] = 'true';
        }
        if (el.pageBreakBefore !== undefined) {
          attrs['data-editor-page-break-before'] =
            typeof el.pageBreakBefore === 'boolean' ||
            typeof el.pageBreakBefore === 'number' ||
            typeof el.pageBreakBefore === 'string'
              ? String(el.pageBreakBefore)
              : String(Boolean(el.pageBreakBefore));
        }
        if (el.widowControl !== undefined) {
          attrs['data-editor-widow-control'] =
            typeof el.widowControl === 'boolean' ||
            typeof el.widowControl === 'number' ||
            typeof el.widowControl === 'string'
              ? String(el.widowControl)
              : String(Boolean(el.widowControl));
        }
        return {
          ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
          ...(Object.keys(style).length > 0 ? { style } : {}),
        } as DOMElementSpecHint;
      },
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
        const blocks = editor.read.nodes.blocks({
          ...(sel ? { at: sel } : {}),
          mode: 'lowest',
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
        pageBreakBefore: () => Boolean(readBlock()?.pageBreakBefore),
        widowControl: () => Boolean(readBlock()?.widowControl),
      };
    },
  });
