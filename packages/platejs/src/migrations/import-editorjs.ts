import type { Descendant } from '../core/types';
import {
  fallbackBlocks,
  element,
  dropProp,
  countNode,
  isRecord,
  pickKey,
  readArray,
  readBool,
  optionalString,
  readWidth,
  readSpanOrStart,
  readString,
  diagnose,
  checkKeys,
  withDepth,
} from './import-core.internal';
import { parseInlineHtml } from './import-editorjs-html.internal';
import {
  importDialect,
  type Dialect,
  type Frame,
} from './import-pipeline.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  Fields,
} from './import-types.internal';

const dataKeys: Record<string, string> = {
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

function record(
  s: ImportState,
  value: unknown,
  p: string,
  t: string,
  keys?: string
) {
  if (!isRecord(value)) {
    if (value != null) dropProp(s, p, t);
    return undefined;
  }
  if (keys !== undefined) checkKeys(s, value, p, t, keys);
  return value;
}

function alignment({ raw, s, p, t }: Frame) {
  const supported = t === 'header' || t === 'paragraph' || t === 'quote';
  const path = `${p}.tunes`;
  const tunes = record(
    s,
    raw.tunes,
    path,
    t,
    supported ? 'alignment anyTuneName' : ''
  );
  if (!tunes || !supported) return undefined;
  const key = pickKey(tunes, 'alignment', 'anyTuneName');
  const value = tunes[key];
  if (value === undefined) return undefined;
  const base = `${path}.${key}`;
  if (!isRecord(value)) {
    dropProp(s, base, t);
    return undefined;
  }
  checkKeys(s, value, base, t, 'alignment');
  return { path: `${base}.alignment`, value: value.alignment };
}

function list(
  s: ImportState,
  items: readonly unknown[],
  listType: string,
  indent: number,
  path: string,
  start?: number
): Descendant[] {
  const out: Descendant[] = [];
  let listStart = start;
  const task = listType === 'task';
  for (const [index, item] of items.entries()) {
    const p = `${path}[${index}]`;
    countNode(s, p, 'listItem');
    const props: Fields = { indent, listStart, listType };
    let text: string;
    let field = p;
    if (typeof item === 'string') {
      text = item;
      if (task) props.checked = false;
    } else if (isRecord(item)) {
      checkKeys(s, item, p, 'list', 'checked content items meta text');
      const k = pickKey(item, 'content', 'text');
      field = `${p}.${k}`;
      text = readString(s, item[k], field, 'list');
      const meta = record(
        s,
        item.meta,
        `${p}.meta`,
        'list',
        task ? 'checked' : ''
      );
      if (task) {
        props.checked =
          readBool(s, meta?.checked, `${p}.meta.checked`, 'list') ??
          readBool(s, item.checked, `${p}.checked`, 'list') ??
          false;
      }
    } else {
      diagnose(s, 'unsupported-node', p, 'list');
      continue;
    }
    const kids = parseInlineHtml(s, text, field, 'list');
    out.push(element('paragraph', p, 'list', props, kids));
    listStart = undefined;
    if (isRecord(item)) {
      const cp = `${p}.items`;
      const nested = readArray(s, item.items, cp, 'list');
      if (nested.length) {
        out.push(
          ...withDepth(s, p, 'list', () =>
            list(s, nested, listType, indent + 1, cp)
          )
        );
      }
    }
  }
  return out;
}

function table(
  s: ImportState,
  rows: readonly unknown[],
  path: string,
  head?: boolean
) {
  const out: Descendant[] = [];
  for (const [i, row] of rows.entries()) {
    const rp = `${path}[${i}]`;
    if (!Array.isArray(row)) {
      diagnose(s, 'unsupported-node', rp, 'table');
      continue;
    }
    countNode(s, rp, 'tableRow');
    const cells: Descendant[] = [];
    for (const [j, cell] of row.entries()) {
      const cp = `${rp}[${j}]`;
      countNode(s, cp, 'tableCell');
      if (typeof cell !== 'string') {
        diagnose(s, 'unsupported-node', cp, 'table');
      }
      const kids = parseInlineHtml(
        s,
        typeof cell === 'string' ? cell : '',
        cp,
        'table'
      );
      cells.push(
        element(
          'tableCell',
          cp,
          'table',
          head && i === 0 ? { header: true } : undefined,
          kids
        )
      );
    }
    out.push(element('tableRow', rp, 'table', undefined, cells));
  }
  return out;
}
const editorjs: Dialect = {
  childKey: 'children',
  root: (input) =>
    isRecord(input) && Array.isArray(input.blocks)
      ? {
          nodes: input.blocks,
          path: '$.blocks',
          check: (s) =>
            checkKeys(s, input, '$', 'editorjs', 'blocks time version'),
        }
      : undefined,
  custom(s, nodes, _raw, p, t, walk) {
    const path = `${p}.children`;
    return nodes.every((e) => typeof e === 'string')
      ? nodes.flatMap((e, i) => parseInlineHtml(s, e, `${path}[${i}]`, t))
      : walk(nodes, path);
  },
  convert(frame) {
    const { s, raw, p, t, emit } = frame;
    checkKeys(s, raw, p, t, 'data id tunes type');
    const { id } = raw;
    const keys = Object.hasOwn(dataKeys, t) ? dataKeys[t] : undefined;
    const path = (key: string) => `${p}.data.${key}`;
    const data = record(s, raw.data, `${p}.data`, t, keys) ?? {};
    const tune = keys === undefined ? undefined : alignment(frame);
    const textAlign =
      data.alignment === undefined ? tune?.value : data.alignment;
    const alignKey =
      data.alignment === undefined && tune ? tune.path : path('alignment');
    const text = (k: string) => readString(s, data[k], path(k), t);
    const str = (k: string) => optionalString(s, data[k], path(k), t);
    const html = (k: string, value = text(k)) =>
      parseInlineHtml(s, value, path(k), t);
    const array = (k: string) => readArray(s, data[k], path(k), t);
    const drop = (k: string) => dropProp(s, path(k), t);
    const flag = (k: string) => {
      if (data[k] != null && data[k] !== false) drop(k);
    };
    switch (t) {
      case 'paragraph':
      case 'header': {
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
      case 'code': {
        return [
          emit('codeBlock', { id, language: str('language') }, [
            { text: text('code') },
          ]),
        ];
      }
      case 'delimiter': {
        return [emit('horizontalRule', { id })];
      }
      case 'quote':
      case 'warning': {
        const quote = t === 'quote';
        const kids: Descendant[] = [];
        for (const k of quote ? ['text', 'caption'] : ['title', 'message']) {
          const value = text(k);
          if (
            k === 'text' ||
            value.trim() ||
            (k === 'message' && !kids.length)
          ) {
            kids.push(
              emit(
                'paragraph',
                k === 'text' ? { textAlign } : undefined,
                html(k, value),
                k === 'text' ? { textAlign: alignKey } : undefined
              )
            );
          }
        }
        return [
          quote
            ? emit('blockquote', { id }, kids)
            : emit('callout', { id, variant: 'warning' }, kids),
        ];
      }
      case 'table': {
        flag('stretched');
        const head = readBool(s, data.withHeadings, path('withHeadings'), t);
        return [
          emit(
            'table',
            { id },
            table(s, array('content'), path('content'), head)
          ),
        ];
      }
      case 'list':
      case 'checklist': {
        const { style } = data;
        if (
          style != null &&
          style !== 'ordered' &&
          style !== 'unordered' &&
          style !== 'checklist'
        ) {
          drop('style');
        }
        const kind =
          t === 'checklist' || style === 'checklist'
            ? 'task'
            : style === 'ordered'
              ? 'numbered'
              : 'bulleted';
        const ordered = kind === 'numbered';
        const meta = record(
          s,
          data.meta,
          path('meta'),
          t,
          ordered ? 'counterType start' : ''
        );
        let start: number | undefined;
        if (ordered && meta) {
          if (meta.counterType != null && meta.counterType !== 'numeric') {
            drop('meta.counterType');
          }
          start = readSpanOrStart(s, meta.start, path('meta.start'), t);
        }
        return list(s, array('items'), kind, 1, path('items'), start);
      }
      case 'simpleImage':
      case 'image':
      case 'attaches':
      case 'embed': {
        const embed = t === 'embed';
        const attach = t === 'attaches';
        if (!attach && !embed) {
          for (const k of ['stretched', 'withBackground', 'withBorder']) {
            flag(k);
          }
        }
        const file = record(
          s,
          data.file,
          path('file'),
          t,
          attach ? 'name url' : 'url'
        );
        let name: string | undefined;
        if (attach) {
          const title = str('title');
          const stored = optionalString(s, file?.name, path('file.name'), t);
          if (title && stored && title !== stored) drop('file.name');
          name = title ?? stored;
        }
        const url = embed
          ? (data.embed ?? data.source)
          : file
            ? file.url
            : data.url;
        const key = embed
          ? `data.${pickKey(data, 'embed', 'source')}`
          : file
            ? 'data.file.url'
            : 'data.url';
        const caption = text('caption');
        return [
          emit(
            embed ? 'mediaEmbed' : attach ? 'file' : 'image',
            {
              id,
              name,
              provider: embed ? str('service') : undefined,
              url,
              width: embed
                ? readWidth(s, data.width, path('width'), t)
                : undefined,
            },
            caption ? html('caption', caption) : undefined,
            { url: key }
          ),
        ];
      }
      default: {
        if (typeof data.text === 'string' && data.text.trim()) {
          return fallbackBlocks(s, t, p, html('text', data.text), id);
        }
        diagnose(s, 'unsupported-node', p, t);
        return [];
      }
    }
  },
};
/** Import an Editor.js JSON output document (`{ blocks }`) into canonical Plate v54 format. */
export function importEditorJs(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('editorjs', input, options, editorjs);
}
