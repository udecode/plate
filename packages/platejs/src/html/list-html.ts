import {
  type Descendant,
  type Editor,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  facet,
  formatFacet,
  hasPlugin,
  HtmlCodecPort,
  type HtmlCodecPortApi,
  isElementNode,
  pluginOptions,
} from '../core';
import { htmlSerialize } from '../core/api-html';
import { getRawSession } from '../core/commit-pipeline';
import { escapeHtmlAttr } from '../core/render-values';
import {
  assertOptionsObject,
  type FormatLossPolicy,
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
  resolveTextParseLimits,
  type TextParseLimits,
} from '../interchange/conversion-laws';
import {
  type BaseHtmlCodecDescriptor,
  type BaseHtmlRuntimeApi,
  decodeListAwareHtml,
  type ListHtmlDiagnostic,
} from './list-html-decode';
import {
  getBaseEditorHtmlApi,
  type ListMarkerReader,
  num,
  resolveIndentOptions,
} from './list-shared';

type SessionPortHost = {
  readonly replacePort?: <T>(token: any, impl: T) => void;
  readonly unregisterPort?: <T>(token: any, expectedImpl?: T) => void;
};

const swapPort = <T>(
  ed: Editor,
  host: SessionPortHost,
  token: any,
  impl: T,
  prior: T | undefined
): (() => void) | undefined => {
  if (
    typeof host?.replacePort !== 'function' ||
    typeof host?.unregisterPort !== 'function'
  ) {
    return undefined;
  }
  host.replacePort(token, impl);
  return () => {
    if (ed.getPort(token) !== impl) return;
    if (prior) host.replacePort?.(token, prior);
    else host.unregisterPort?.(token, impl);
  };
};

export function activateListHtml(ed: Editor, resolveMarker?: ListMarkerReader) {
  if (!hasPlugin(ed, 'html')) return undefined;
  const priorHtmlPort = ed.getPort(EditorHtmlApiPort);
  const htmlApi = { ...priorHtmlPort } as Record<string | symbol, unknown>;
  const getBaseHtmlApi = (): BaseHtmlRuntimeApi | undefined =>
    (getBaseEditorHtmlApi(ed) ?? priorHtmlPort) as unknown as
      | BaseHtmlRuntimeApi
      | undefined;
  const portHost = (getRawSession(ed) ??
    ed.getSession()) as unknown as SessionPortHost;

  const preparedTypes = new Set<string>();
  for (const [key, codec] of facet(ed, formatFacet).get('html') ?? []) {
    if ((codec as BaseHtmlCodecDescriptor)?.prepareDocument) {
      preparedTypes.add(key);
    }
  }
  const usesRoots = [...ed.state.schema.nodes.values()].some(
    (s) => s.contentRoots && Object.keys(s.contentRoots).length > 0
  );
  const hasPrepared = (items: readonly Descendant[]): boolean =>
    items.some(
      (item) =>
        isElementNode(item) &&
        (preparedTypes.has(item.type) || hasPrepared(item.children))
    );
  const parsePrepared = (html: string, options?: Record<string, unknown>) => {
    if (!preparedTypes.size && !usesRoots) return undefined;
    const result = getBaseHtmlApi()?.parseDocument?.(html, options);
    return result &&
      (!result.ok ||
        result.document?.roots ||
        hasPrepared(result.document?.children ?? []))
      ? result
      : undefined;
  };

  const deserialize = (html = '') => {
    const source = typeof html === 'string' ? html : '';
    const result = parsePrepared(source);
    return result?.ok && result.document
      ? [...result.document.children]
      : [
          ...decodeListAwareHtml(
            source,
            ed,
            undefined,
            [],
            getBaseHtmlApi(),
            resolveMarker
          ),
        ];
  };

  const priorCodec = ed.getPort(HtmlCodecPort);
  let disposed = false;
  const listHtmlCodec: HtmlCodecPortApi = {
    parse: deserialize,
    serialize: (nodes) => {
      const serialize = (items: readonly Descendant[]): string => {
        if (priorCodec) return priorCodec.serialize(items);
        const res = htmlSerialize(ed, { children: items });
        return res.ok ? res.data : '';
      };
      portHost.unregisterPort?.(HtmlCodecPort, listHtmlCodec);
      try {
        const { offset, unit } = resolveIndentOptions(
          pluginOptions(ed, 'indent')
        );
        const validUnit = /^[a-z%]+$/i.test(unit);
        return nodes
          .map((node) => {
            const body = serialize([node]);
            if (!isElementNode(node)) return body;
            const attrs: string[] = [];
            const css: string[] = [];
            const attr = (name: string, value: unknown) => {
              if (
                typeof value === 'number' ||
                typeof value === 'boolean' ||
                typeof value === 'string'
              ) {
                attrs.push(
                  `data-editor-html-${name}="${escapeHtmlAttr(String(value))}"`
                );
              }
            };
            const length = (key: string, value: unknown) => {
              if (
                validUnit &&
                typeof value === 'number' &&
                Number.isFinite(value)
              ) {
                css.push(`${key}: ${value}${unit}`);
              }
            };
            attr('indent', node.indent);
            attr('indent-start', node.indentStart);
            length(
              'margin-left',
              node.indentStart ??
                (node.indent ? num(node.indent) * offset : undefined)
            );
            length('margin-right', node.indentEnd);
            length('text-indent', node.firstLineIndent);
            const marker = resolveMarker?.(nodes, node);
            if (marker) {
              const tag = marker.type === 'numbered' ? 'ol' : 'ul';
              attr('list-type', marker.type);
              attr('list-id', node.listId ?? 'default');
              attr('list-start', node.listStart);
              attr('list-restart', node.listRestart);
              attr('checked', node.checked);
              attr('list-style', node.listStyle);
              if (node.listLevels) {
                attr('list-levels', JSON.stringify(node.listLevels));
              }
              const start =
                marker.ordinal === undefined
                  ? ''
                  : ` start="${marker.ordinal}"`;
              if (/^[a-z0-9-]+$/i.test(marker.cssStyle)) {
                css.push(`list-style-type: ${marker.cssStyle}`);
              }
              return `<${tag}${start}><li ${attrs.join(' ')} style="${escapeHtmlAttr(css.join('; '))}">${body}</li></${tag}>`;
            }
            if (css.length) {
              attrs.push(`style="${escapeHtmlAttr(css.join('; '))}"`);
            }
            return attrs.length
              ? body.replace(
                  /^<([a-z0-9]+)/i,
                  (_: string, tag: string) => `<${tag} ${attrs.join(' ')}`
                )
              : body;
          })
          .join('');
      } finally {
        if (!disposed) portHost.replacePort?.(HtmlCodecPort, listHtmlCodec);
        else if (priorCodec && ed.getPort(HtmlCodecPort) === undefined) {
          portHost.replacePort?.(HtmlCodecPort, priorCodec);
        }
      }
    },
  };
  const unregisterCodec = swapPort(
    ed,
    portHost,
    HtmlCodecPort,
    listHtmlCodec,
    priorCodec
  );

  htmlApi[Symbol.for('platejs.vnext.listAwareHtml')] = true;
  const parse = (html = '', parseOptions?: Record<string, unknown>) => {
    assertOptionsObject('HTML parse', parseOptions, true);
    resolveLossPolicy(parseOptions?.lossPolicy as FormatLossPolicy | undefined);
    resolveTextParseLimits(
      'HTML',
      parseOptions?.limits as Partial<TextParseLimits> | undefined
    );
    const parsed = parsePrepared(html, parseOptions);
    if (parsed) {
      return parsed.ok ? { ...parsed, data: parsed.document } : parsed;
    }
    const diagnostics: ListHtmlDiagnostic[] = [];
    const document = {
      children: decodeListAwareHtml(
        html,
        ed,
        parseOptions,
        diagnostics,
        getBaseHtmlApi(),
        resolveMarker
      ),
    };
    const partitioned = partitionErrorFirstDiagnostics(diagnostics);
    return partitioned
      ? { diagnostics: partitioned, ok: false }
      : { data: document, diagnostics, document, ok: true };
  };
  htmlApi.deserialize = deserialize;
  htmlApi.parse = parse;
  htmlApi.parseDocument = parse;
  htmlApi.parseSlice = (html = '', parseOptions?: Record<string, unknown>) => {
    const parsed = parse(html, parseOptions);
    if (!parsed.ok || !parsed.document) return parsed;
    const slice = {
      content: parsed.document.children,
      ...('roots' in parsed.document ? { roots: parsed.document.roots } : {}),
      openEnd: 0,
      openStart: 0,
    };
    return { data: slice, diagnostics: parsed.diagnostics, ok: true, slice };
  };
  const unregisterHtmlPort = swapPort(
    ed,
    portHost,
    EditorHtmlApiPort,
    htmlApi as unknown as EditorHtmlPortApi,
    priorHtmlPort
  );
  return () => {
    disposed = true;
    unregisterHtmlPort?.();
    unregisterCodec?.();
  };
}
