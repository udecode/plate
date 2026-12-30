import type { Descendant } from './detached.internal';
import * as C from './import-core.internal';
import { parseInlineHtml } from './import-editorjs-html.internal';
import {
  type Dialect,
  type Frame,
  importDialect,
} from './import-pipeline.internal';
import type {
  Fields,
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
} from './import-types.internal';

const DATA_KEYS: Readonly<Record<string, string>> = {
  attaches: 'caption file title url',
  checklist: 'items meta style',
  code: 'code language',
  delimiter: '',
  embed: 'caption embed service source width',
  header: 'alignment level text',
  image: 'caption file stretched url withBackground withBorder',
  list: 'items meta style',
  paragraph: 'alignment text',
  quote: 'alignment caption text',
  simpleImage: 'caption file stretched url withBackground withBorder',
  table: 'content stretched withHeadings',
  warning: 'message title',
};

const rec = (
  s: ImportState,
  v: unknown,
  p: string,
  t: string,
  keys?: string
) => {
  if (!C.isRecord(v)) {
    if (v != null) C.dropProp(s, p, t);
    return undefined;
  }
  if (keys !== undefined) C.checkKeys(s, v, p, t, keys);
  return v;
};

const readAlignTune = ({ p, raw, s, t }: Frame) => {
  const ok = t === 'header' || t === 'paragraph' || t === 'quote';
  const tp = `${p}.tunes`;
  const tunes = rec(s, raw.tunes, tp, t, ok ? 'alignment anyTuneName' : '');
  if (!tunes || !ok) return undefined;
  const k = C.pickKey(tunes, 'alignment', 'anyTuneName');
  const v = tunes[k];
  if (v === undefined) return undefined;
  const base = `${tp}.${k}`;
  if (!C.isRecord(v)) {
    C.dropProp(s, base, t);
    return undefined;
  }
  C.checkKeys(s, v, base, t, 'alignment');
  return { path: `${base}.alignment`, value: v.alignment };
};

const convertList = (
  s: ImportState,
  items: readonly unknown[],
  listType: string,
  indent: number,
  path: string,
  start?: number
): Descendant[] => {
  const out: Descendant[] = [];
  let listStart = start;
  const task = listType === 'task';
  items.forEach((item, i) => {
    const p = `${path}[${i}]`;
    C.countNode(s, p, 'listItem');
    const props: Fields = { indent, listStart, listType };
    let text: string;
    let field = p;
    if (typeof item === 'string') {
      text = item;
      if (task) props.checked = false;
    } else if (C.isRecord(item)) {
      const ir = C.propsOf(s, item, p, 'list');
      ir.k('checked content items meta text');
      const k = C.pickKey(item, 'content', 'text');
      field = `${p}.${k}`;
      text = ir.s(k);
      const meta = rec(
        s,
        item.meta,
        `${p}.meta`,
        'list',
        task ? 'checked' : ''
      );
      if (task) {
        props.checked =
          C.readBool(s, meta?.checked, `${p}.meta.checked`, 'list') ??
          ir.b('checked') ??
          false;
      }
    } else {
      C.diagnose(s, 'unsupported-node', p, 'list');
      return;
    }
    out.push(
      C.element(
        'paragraph',
        p,
        'list',
        props,
        parseInlineHtml(s, text, field, 'list')
      )
    );
    listStart = undefined;
    if (C.isRecord(item)) {
      const cp = `${p}.items`;
      const nested = C.readArray(s, item.items, cp, 'list');
      if (nested.length) {
        out.push(
          ...C.withDepth(s, p, 'list', () =>
            convertList(s, nested, listType, indent + 1, cp)
          )
        );
      }
    }
  });
  return out;
};

const convertTable = (
  s: ImportState,
  rows: readonly unknown[],
  path: string,
  head?: boolean
) =>
  rows.flatMap((row, i) => {
    const rp = `${path}[${i}]`;
    if (!Array.isArray(row)) {
      C.diagnose(s, 'unsupported-node', rp, 'table');
      return [];
    }
    C.countNode(s, rp, 'tableRow');
    return [
      C.element(
        'tableRow',
        rp,
        'table',
        undefined,
        row.map((cell, j) => {
          const cp = `${rp}[${j}]`;
          C.countNode(s, cp, 'tableCell');
          if (typeof cell !== 'string') {
            C.diagnose(s, 'unsupported-node', cp, 'table');
          }
          return C.element(
            'tableCell',
            cp,
            'table',
            head && i === 0 ? { header: true } : undefined,
            parseInlineHtml(
              s,
              typeof cell === 'string' ? cell : '',
              cp,
              'table'
            )
          );
        })
      ),
    ];
  });

const editorjs: Dialect = {
  childKey: 'children',
  convert(frame) {
    const { emit, p, r, raw, s, t } = frame;
    r.k('data id tunes type');
    const { id } = raw;
    const keys = Object.hasOwn(DATA_KEYS, t) ? DATA_KEYS[t] : undefined;
    const data = rec(s, raw.data, `${p}.data`, t, keys) ?? {};
    const d = C.propsOf(s, data, `${p}.data`, t);
    const tune = keys === undefined ? undefined : readAlignTune(frame);
    const textAlign =
      data.alignment === undefined ? tune?.value : data.alignment;
    const alignKey =
      data.alignment === undefined && tune ? tune.path : `${d.p}.alignment`;
    const html = (k: string, v = d.s(k)) =>
      parseInlineHtml(s, v, `${d.p}.${k}`, t);
    const flag = (k: string) => {
      if (data[k] != null && data[k] !== false) d.d(k);
    };

    if (t === 'paragraph' || t === 'header') {
      const h = t === 'header';
      return [
        emit(
          h ? 'heading' : t,
          { id, level: h ? (data.level ?? 2) : undefined, textAlign },
          html('text'),
          h
            ? { level: 'data.level', textAlign: alignKey }
            : { textAlign: alignKey }
        ),
      ];
    }
    if (t === 'code') {
      return [
        emit('codeBlock', { id, language: d.o('language') }, [
          { text: d.s('code') },
        ]),
      ];
    }
    if (t === 'delimiter') return [emit('horizontalRule', { id })];
    if (t === 'quote' || t === 'warning') {
      const q = t === 'quote';
      const kids: Descendant[] = [];
      for (const k of q ? ['text', 'caption'] : ['title', 'message']) {
        const v = d.s(k);
        if (k === 'text' || v.trim() || (k === 'message' && !kids.length)) {
          kids.push(
            emit(
              'paragraph',
              k === 'text' ? { textAlign } : undefined,
              html(k, v),
              k === 'text' ? { textAlign: alignKey } : undefined
            )
          );
        }
      }
      return [
        q
          ? emit('blockquote', { id }, kids)
          : emit('callout', { id, variant: 'warning' }, kids),
      ];
    }
    if (t === 'table') {
      flag('stretched');
      return [
        emit(
          'table',
          { id },
          convertTable(s, d.a('content'), `${d.p}.content`, d.b('withHeadings'))
        ),
      ];
    }
    if (t === 'list' || t === 'checklist') {
      const { style } = data;
      if (
        style != null &&
        style !== 'ordered' &&
        style !== 'unordered' &&
        style !== 'checklist'
      ) {
        d.d('style');
      }
      const kind =
        t === 'checklist' || style === 'checklist'
          ? 'task'
          : style === 'ordered'
            ? 'numbered'
            : 'bulleted';
      const ordered = kind === 'numbered';
      const meta = rec(
        s,
        data.meta,
        `${d.p}.meta`,
        t,
        ordered ? 'counterType start' : ''
      );
      let start: number | undefined;
      if (ordered && meta) {
        const mr = C.propsOf(s, meta, `${d.p}.meta`, t);
        if (meta.counterType != null && meta.counterType !== 'numeric') {
          mr.d('counterType');
        }
        start = mr.n('start');
      }
      return convertList(s, d.a('items'), kind, 1, `${d.p}.items`, start);
    }
    if (
      t === 'simpleImage' ||
      t === 'image' ||
      t === 'attaches' ||
      t === 'embed'
    ) {
      const embed = t === 'embed';
      const attach = t === 'attaches';
      if (!attach && !embed) {
        flag('stretched');
        flag('withBackground');
        flag('withBorder');
      }
      const file = rec(
        s,
        data.file,
        `${d.p}.file`,
        t,
        attach ? 'name url' : 'url'
      );
      let name: string | undefined;
      if (attach) {
        const title = d.o('title');
        const stored = C.optionalString(s, file?.name, `${d.p}.file.name`, t);
        if (title && stored && title !== stored) {
          C.dropProp(s, `${d.p}.file.name`, t);
        }
        name = title ?? stored;
      }
      const caption = d.s('caption');
      return [
        emit(
          embed ? 'mediaEmbed' : attach ? 'file' : 'image',
          {
            id,
            name,
            provider: embed ? d.o('service') : undefined,
            url: embed
              ? (data.embed ?? data.source)
              : file
                ? file.url
                : data.url,
            width: embed ? d.w('width') : undefined,
          },
          caption ? html('caption', caption) : undefined,
          {
            url: embed
              ? `data.${C.pickKey(data, 'embed', 'source')}`
              : file
                ? 'data.file.url'
                : 'data.url',
          }
        ),
      ];
    }
    if (typeof data.text === 'string' && data.text.trim()) {
      return C.fallbackBlocks(s, t, p, html('text', data.text), id);
    }
    C.diagnose(s, 'unsupported-node', p, t);
    return [];
  },
  custom: (s, nodes, _raw, p, t, walk) =>
    nodes.every((e) => typeof e === 'string')
      ? nodes.flatMap((e, i) => parseInlineHtml(s, e, `${p}.children[${i}]`, t))
      : walk(nodes, `${p}.children`),
  root: (input) =>
    C.isRecord(input) && Array.isArray(input.blocks)
      ? {
          check: (s) =>
            C.checkKeys(s, input, '$', 'editorjs', 'blocks time version'),
          nodes: input.blocks,
          path: '$.blocks',
        }
      : undefined,
};

/** Import an Editor.js JSON output document (`{ blocks }`) into canonical Plate v54 format. */
export function importEditorJs(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('editorjs', input, options, editorjs);
}
