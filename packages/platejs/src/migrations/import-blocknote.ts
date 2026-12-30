import type { Descendant } from './detached.internal';
import * as C from './import-core.internal';
import { customNodeFor, dispatchNode } from './import-custom-mappers.internal';
import { readTextMarks } from './import-marks.internal';
import { type Dialect, importDialect } from './import-pipeline.internal';
import type {
  Fields,
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
} from './import-types.internal';

type ConvertInline = (raw: unknown, path: string, t?: string) => Descendant[];

const BN_CSS: Readonly<Record<string, string>> = {
  backgroundColor: 'backgroundColor',
  textColor: 'color',
};
const BN_LIST: Readonly<Record<string, readonly [string, string]>> = {
  bulletListItem: ['', 'bulleted'],
  checkListItem: [' checked', 'task'],
  numberedListItem: [' start', 'numbered'],
};
const TEXT_KEYS = 'backgroundColor textAlignment textColor';
const MEDIA_KEYS =
  'backgroundColor caption name previewWidth showPreview textAlignment url';
const MEDIA_RE = /^(?:audio|file|image|video)$/u;

const colorOf = (p: Fields, k: string): unknown =>
  p[k] == null || p[k] === '' || p[k] === 'default' ? undefined : p[k];
const alignOf = (p: Fields): unknown =>
  p.textAlignment == null ||
  p.textAlignment === '' ||
  p.textAlignment === 'left'
    ? undefined
    : p.textAlignment;

const applyColor = (
  nodes: readonly Descendant[],
  color: unknown,
  p: string,
  t: string
): Descendant[] => {
  if (!color || color === 'default') return [...nodes];
  if (!nodes.length) {
    return [
      { [C.IMPORT_META]: [p, t], color, text: '' } as unknown as Descendant,
    ];
  }
  return nodes.map((n): Descendant =>
    C.isTextNode(n)
      ? n.color === undefined
        ? ({ ...n, color } as unknown as Descendant)
        : n
      : C.isElementNode(n)
        ? { ...n, children: applyColor(n.children, color, p, t) }
        : n
  );
};

const checkProps = (
  pr: C.Props,
  keys: string,
  flags: number,
  depth = 0,
  pt?: string
) => {
  pr.k(keys);
  if (flags & 1 && colorOf(pr.rec, 'backgroundColor') !== undefined) {
    pr.d('backgroundColor');
  }
  if (flags & 2 && colorOf(pr.rec, 'textColor') !== undefined) {
    pr.d('textColor');
  }
  if (flags & 4 && alignOf(pr.rec) !== undefined) pr.d('textAlignment');
  if (depth > 0 && pt && !C.acceptsIndent(pr.st, pt)) {
    C.diagnose(
      pr.st,
      'dropped-property',
      pr.p.slice(0, -6),
      pr.t,
      'lossy',
      'indent'
    );
  }
};

const hasContent = (v: unknown): boolean =>
  (typeof v === 'string' && v.length > 0) ||
  (Array.isArray(v) && v.length > 0) ||
  C.isRecord(v);

const nonNegInt = (r: C.Props, k: string): number => {
  const v = r.rec[k];
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
  if (v != null) r.d(k);
  return 0;
};

const convertCell = (
  s: ImportState,
  raw: unknown,
  cp: string,
  header: boolean,
  convertInline: ConvertInline
): Descendant[] => {
  C.countNode(s, cp, 'tableCell');
  if (C.isRecord(raw)) {
    const ct = typeof raw.type === 'string' ? raw.type : 'tableCell';
    const custom = customNodeFor(s, ct, raw, cp, (nodes) =>
      C.withDepth(s, cp, ct, () => convertInline(nodes, `${cp}.content`, ct))
    );
    if (custom) return custom;
    C.checkKeys(s, raw, cp, ct, 'content props type');
  }
  const rawProps = C.isRecord(raw) ? raw.props : undefined;
  const props: Fields = C.isRecord(rawProps) ? rawProps : {};
  if (rawProps != null && !C.isRecord(rawProps)) {
    C.dropProp(s, `${cp}.props`, 'tableCell');
  }
  const pr = C.propsOf(s, props, `${cp}.props`, 'tableCell');
  if (C.isRecord(rawProps)) {
    pr.k('backgroundColor colspan rowspan textAlignment textColor');
  }
  let inline: Descendant[];
  if (Array.isArray(raw)) inline = convertInline(raw, cp, 'tableCell');
  else if (C.isRecord(raw)) {
    inline = convertInline(raw.content, `${cp}.content`, 'tableCell');
  } else {
    C.diagnose(s, 'unsupported-node', cp, 'tableCell');
    inline = [{ text: '' }];
  }
  return [
    C.element(
      'tableCell',
      cp,
      'tableCell',
      {
        backgroundColor: colorOf(props, 'backgroundColor'),
        colSpan: pr.n('colspan'),
        header: header ? true : undefined,
        rowSpan: pr.n('rowspan'),
      },
      [
        C.element(
          'paragraph',
          cp,
          'tableCell',
          { textAlign: alignOf(props) },
          applyColor(
            inline,
            colorOf(props, 'textColor'),
            `${cp}.props`,
            'tableCell'
          ),
          { textAlign: 'props.textAlignment' }
        ),
      ],
      { backgroundColor: 'props.backgroundColor' }
    ),
  ];
};

const convertTable = (
  s: ImportState,
  block: Fields,
  pr: C.Props,
  p: string,
  t: string,
  depth: number,
  convertInline: ConvertInline
): Descendant => {
  checkProps(pr, 'backgroundColor textColor', 3, depth, 'table');
  const { content, id } = block;
  return C.withDepth(s, p, t, () => {
    if (!C.isRecord(content) || !Array.isArray(content.rows)) {
      C.diagnose(s, 'unsupported-node', `${p}.content`, t);
      return C.element('table', p, t, { id }, [
        C.element('tableRow', p, 'tableRow', undefined, [
          C.element('tableCell', p, 'tableCell'),
        ]),
      ]);
    }
    const cr = C.propsOf(s, content, `${p}.content`, t);
    cr.k('columnWidths headerCols headerRows rows type');
    const headerRows = nonNegInt(cr, 'headerRows');
    const headerCols = nonNegInt(cr, 'headerCols');
    return C.element(
      'table',
      p,
      t,
      {
        columnWidths: C.readColumnWidths(
          s,
          content.columnWidths,
          `${p}.content.columnWidths`,
          t
        ),
        id,
      },
      (content.rows as unknown[]).flatMap((rawRowInput, ri) => {
        const rp = `${p}.content.rows[${ri}]`;
        if (!C.isRecord(rawRowInput) || !Array.isArray(rawRowInput.cells)) {
          C.diagnose(s, 'unsupported-node', rp, 'tableRow');
          return [];
        }
        return dispatchNode(
          s,
          rawRowInput,
          rp,
          (nodes) =>
            C.withDepth(s, rp, 'tableRow', () =>
              convertInline(nodes, `${rp}.cells`, 'tableRow')
            ),
          (rawRow) => {
            C.checkKeys(s, rawRow, rp, 'tableRow', 'cells');
            return [
              C.element(
                'tableRow',
                rp,
                'tableRow',
                undefined,
                (rawRow.cells as unknown[]).flatMap((cell, ci) =>
                  convertCell(
                    s,
                    cell,
                    `${rp}.cells[${ci}]`,
                    ri < headerRows || ci < headerCols,
                    convertInline
                  )
                )
              ),
            ];
          },
          { defaultType: 'tableRow', unknownType: 'tableRow' }
        );
      })
    );
  });
};

const convertInlineList = (
  s: ImportState,
  raw: unknown,
  path: string,
  ownerType = 'blocknote'
): Descendant[] => {
  if (typeof raw === 'string') return [{ text: raw }];
  if (!Array.isArray(raw)) {
    if (raw != null) C.dropProp(s, path, ownerType);
    return [];
  }
  return raw.flatMap<Descendant>((item, i) => {
    const ip = `${path}[${i}]`;
    if (typeof item === 'string') return [{ text: item }];
    return dispatchNode(
      s,
      item,
      ip,
      (nodes, _rec, t) =>
        C.withDepth(s, ip, t, () =>
          convertInlineList(s, nodes, `${ip}.content`, t)
        ),
      (rec, t) => {
        const ir = C.propsOf(s, rec, ip, t);
        if (t === 'text') {
          ir.k('styles text type');
          const styles = C.isRecord(rec.styles) ? rec.styles : undefined;
          if (rec.styles != null && !styles) ir.d('styles');
          return [
            {
              ...(styles ? readTextMarks(s, styles, `${ip}.styles`, true) : {}),
              text: ir.s('text'),
            },
          ];
        }
        if (t === 'link') {
          ir.k('content href type');
          return [
            C.element(
              'link',
              ip,
              t,
              { url: rec.href },
              C.withDepth(s, ip, t, () =>
                convertInlineList(s, rec.content, `${ip}.content`, t)
              ),
              { url: 'href' }
            ),
          ];
        }
        if (t === 'mention') {
          ir.k('props type');
          const mp = C.isRecord(rec.props) ? rec.props : {};
          if (rec.props != null && !C.isRecord(rec.props)) ir.d('props');
          const mr = C.propsOf(s, mp, `${ip}.props`, t);
          mr.k('id label user');
          const label = mr.o('label');
          return C.mention(
            s,
            ip,
            t,
            C.firstString(s, mp, `${ip}.props`, t, 'user', 'id') ?? label,
            label
          );
        }
        if (hasContent(rec.content)) {
          const inner = C.withDepth(s, ip, t, () =>
            convertInlineList(s, rec.content, `${ip}.content`, t)
          );
          C.diagnose(s, 'fallback-block', ip, t);
          return inner;
        }
        C.diagnose(s, 'unsupported-node', ip, t);
        return [];
      },
      { inlineContext: true }
    );
  });
};

const blocknote: Dialect = {
  childKey: 'children',
  convert(frame) {
    const { children, emit, indent: depth, p, r, raw, s, t } = frame;
    r.k('children content id props type');
    const kids = r.a('children');
    const props = C.isRecord(raw.props) ? raw.props : {};
    if (raw.props != null && !C.isRecord(raw.props)) r.d('props');
    const pr = C.propsOf(s, props, `${p}.props`, t);
    const { id } = raw;
    const inline = () => convertInlineList(s, raw.content, `${p}.content`, t);
    const colored = () =>
      applyColor(inline(), colorOf(props, 'textColor'), `${p}.props`, t);
    const nested = (d: number) => (kids.length ? children(d) : []);

    if (t === 'paragraph' || t === 'heading' || Object.hasOwn(BN_LIST, t)) {
      const list = Object.hasOwn(BN_LIST, t) ? BN_LIST[t] : undefined;
      const h = t === 'heading';
      checkProps(
        pr,
        TEXT_KEYS + (h ? ' isToggleable level' : (list?.[0] ?? '')),
        1
      );
      const kidsInl = colored();
      if (h) {
        const level = props.level ?? 1;
        if (pr.b('isToggleable') === true) {
          if (depth > 0 && !C.acceptsIndent(s, 'details')) {
            C.diagnose(s, 'dropped-property', p, t, 'lossy', 'indent');
          }
          if (alignOf(props) !== undefined) pr.d('textAlignment');
          return [
            emit('details', { id }, [
              C.element(
                'summary',
                p,
                t,
                {
                  level:
                    typeof level === 'number' && level >= 1 && level <= 6
                      ? level
                      : 1,
                },
                kidsInl
              ),
              ...nested(0),
            ]),
          ];
        }
        if (depth > 0 && !C.acceptsIndent(s, 'heading')) {
          C.diagnose(s, 'dropped-property', p, t, 'lossy', 'indent');
        }
        return [
          emit(t, { id, level, textAlign: alignOf(props) }, kidsInl, {
            level: 'props.level',
            textAlign: 'props.textAlignment',
          }),
          ...nested(depth),
        ];
      }
      const bProps = list
        ? {
            checked:
              t === 'checkListItem' ? (pr.b('checked') ?? false) : undefined,
            id,
            indent: depth + 1,
            listStart: t === 'numberedListItem' ? pr.n('start') : undefined,
            listType: list[1],
            textAlign: alignOf(props),
          }
        : {
            id,
            indent: depth || undefined,
            textAlign: alignOf(props),
          };
      return [
        emit('paragraph', bProps, kidsInl, {
          textAlign: 'props.textAlignment',
        }),
        ...nested(depth + 1),
      ];
    }
    if (t === 'toggleListItem' || t === 'quote') {
      const q = t === 'quote';
      checkProps(pr, TEXT_KEYS, q ? 1 : 5, depth, q ? 'blockquote' : 'details');
      return [
        emit(q ? 'blockquote' : 'details', { id }, [
          C.element(
            q ? 'paragraph' : 'summary',
            p,
            t,
            q ? { textAlign: alignOf(props) } : undefined,
            colored(),
            q ? { textAlign: 'props.textAlignment' } : undefined
          ),
          ...nested(0),
        ]),
      ];
    }
    if (t === 'codeBlock') {
      checkProps(pr, 'language', 0, depth, 'codeBlock');
      const code = inline();
      if (code.some((n) => C.isTextNode(n) && Object.keys(n).length > 1)) {
        C.diagnose(s, 'dropped-mark', `${p}.content`, t);
      }
      return [
        emit(t, { id, language: pr.o('language') }, [
          { text: C.plainText(code, s) },
        ]),
        ...nested(depth),
      ];
    }
    if (t === 'divider') {
      checkProps(pr, '', 0, depth, 'horizontalRule');
      return [emit('horizontalRule', { id }), ...nested(depth)];
    }
    if (t === 'table') {
      return [
        convertTable(s, raw, pr, p, t, depth, (nodes, cp, ot) =>
          convertInlineList(s, nodes, cp, ot)
        ),
        ...nested(depth),
      ];
    }
    if (MEDIA_RE.test(t)) {
      checkProps(pr, MEDIA_KEYS, 5, depth, t);
      if (props.showPreview != null && props.showPreview !== true) {
        pr.d('showPreview');
      }
      const name = pr.o('name');
      if (name !== undefined && (t === 'video' || t === 'audio')) pr.d('name');
      return [
        emit(
          t,
          {
            alt: t === 'image' ? name : undefined,
            id,
            indent: depth > 0 && C.acceptsIndent(s, t) ? depth : undefined,
            name: t === 'file' ? name : undefined,
            url: props.url,
            width: pr.w('previewWidth'),
          },
          [{ text: pr.s('caption') }],
          { url: 'props.url' }
        ),
        ...nested(depth),
      ];
    }
    return C.fallbackBlocks(s, t, p, [...inline(), ...nested(depth)], id);
  },
  custom: (s, nodes, raw, p, t, walk, indent, isInline) =>
    isInline ||
    nodes === raw.content ||
    nodes.some(
      (e) =>
        typeof e === 'string' || (C.isRecord(e) && !Array.isArray(e.children))
    )
      ? convertInlineList(s, nodes, `${p}.content`, t)
      : walk(nodes, `${p}.children`, indent + 1),
  markMap: BN_CSS,
  root: (input) =>
    Array.isArray(input) ? { nodes: input, path: '$' } : undefined,
};

/** Import a BlockNote JSON block array into canonical Plate v54 format. */
export function importBlockNote(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('blocknote', input, options, blocknote);
}
