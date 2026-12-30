import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON as Descendant,
} from '../../core';
import { isUnsafeCssValue, isUnsafeStyleAttr } from '../../html/engine/spec';
import { writeCss } from '../../html/engine/write';
import { nodePlainText as nodeText } from '../../interchange/json-helpers';
import { isEscapedIn } from '../read';
import { markGfmAlertText } from '../safety';
import type { IrNode, IrTagAttr } from '../types';
import {
  type DecodeRuleCtx,
  type EncodeRuleCtx,
  getMarkdownParagraphType,
  groupInlineRuns,
  type RuleCollector,
  type RuleDeclaration,
} from './codec';
import { decodeListMarkdown } from './lists';
import { addMediaAndLinkRules } from './media';

export const jsxAttr = (
  name: string,
  value: string | null = null
): IrTagAttr => ({ name, type: 'mdxJsxAttribute', value });
export const jsxEl = (
  name: string,
  attributes: IrTagAttr[],
  children: IrNode[] = [],
  inline = false
): IrNode => ({
  attributes,
  children,
  name,
  type: inline ? 'mdxJsxTextElement' : 'mdxJsxFlowElement',
});
export const paraIr = (children: IrNode[]): IrNode => ({
  children,
  type: 'paragraph',
});

const isHeadingLevel = (v: unknown): v is 1 | 2 | 3 | 4 | 5 | 6 =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 6;
const isNonBlank = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0;
const groupBlocks = (
  nodes: readonly Descendant[],
  ctx: Pick<DecodeRuleCtx | EncodeRuleCtx, 'isBlock' | 'isInline' | 'registry'>,
  checkBlock = true,
  defaultEmpty = true,
  paragraphType = getMarkdownParagraphType(ctx.registry)
) =>
  groupInlineRuns(nodes, {
    defaultEmpty,
    isBlock: checkBlock
      ? (c) => !ctx.isInline(c) && ctx.isBlock(c)
      : (c) => !ctx.isInline(c),
    paragraphType,
  });

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const BORDER_RE = /^([\d.]+)(px|pt)\s+(solid|dashed|dotted|double)\s+(.+)$/;
const toPx = (n: string, u: string) => Number(n) * (u === 'pt' ? 4 / 3 : 1);

const parseStyleDecls = (style = ''): Record<string, string> => {
  const map: Record<string, string> = {};
  for (const d of style.split(';')) {
    const c = d.indexOf(':');
    const p = c > 0 ? d.slice(0, c).trim().toLowerCase() : '';
    const v = c > 0 ? d.slice(c + 1).trim() : '';
    if (
      p &&
      v &&
      !/^(?:__proto__|constructor|prototype)$/.test(p) &&
      !isUnsafeStyleAttr(`${p}: ${v}`)
    ) {
      map[p] = v.replace(/\s*!important$/i, '');
    }
  }
  return map;
};

const encodeParaStyle = (node: ElementNode, has: (k: string) => boolean) => {
  const css: Record<string, string> = {};
  const b =
    has('paragraphBorder') &&
    node.paragraphBorder &&
    typeof node.paragraphBorder === 'object' &&
    !Array.isArray(node.paragraphBorder)
      ? (node.paragraphBorder as Record<string, unknown>)
      : null;
  const stroke = b
    ? `${typeof b.width === 'number' ? b.width : 1}px ${typeof b.style === 'string' && /^(?:solid|dashed|dotted|double)$/.test(b.style) ? b.style : 'solid'} ${typeof b.color === 'string' && !isUnsafeCssValue(b.color) ? b.color : 'currentColor'}`
    : undefined;
  if (b && stroke) {
    for (const s of SIDES) if (b[s]) css[`border-${s}`] = stroke;
    if (typeof b.padding === 'number') css.padding = `${b.padding}px`;
  }
  if (
    has('paragraphShading') &&
    typeof node.paragraphShading === 'string' &&
    !isUnsafeCssValue(node.paragraphShading)
  ) {
    css['background-color'] = node.paragraphShading;
  }
  return { between: Boolean(b?.between), css, stroke };
};

const decodeParaStyle = (
  css: Record<string, string>,
  has: (k: string) => boolean,
  between: boolean,
  betweenStroke?: string
) => {
  const props: Record<string, unknown> = {};
  const bg = css['background-color'];
  if (has('paragraphShading') && bg && bg !== 'transparent') {
    props.paragraphShading = bg;
  }
  if (has('paragraphBorder')) {
    const border: Record<string, unknown> = {};
    for (const s of [...SIDES, 'between'] as const) {
      const m = BORDER_RE.exec(
        (s === 'between' && between ? betweenStroke : css[`border-${s}`]) ?? ''
      );
      if (m && !isUnsafeCssValue(m[4])) {
        Object.assign(border, {
          [s]: true,
          color: m[4],
          style: m[3],
          width: toPx(m[1], m[2]),
        });
      }
    }
    if (border.width) {
      if (between) border.between = true;
      const pad = /^([\d.]+)(px|pt)$/.exec(css.padding ?? '');
      if (pad) border.padding = toPx(pad[1], pad[2]);
      props.paragraphBorder = border;
    }
  }
  return props;
};

export const splitDisallowed = (
  children: readonly Descendant[],
  isAllowed: (c: Descendant) => boolean,
  isBlockEl: (c: ElementNode) => boolean,
  wrapRun: (run: Descendant[]) => Descendant
) => {
  if (children.every(isAllowed)) return null;
  const nodes: Descendant[] = [];
  let run: Descendant[] = [];
  let lifted = false;
  let firstType: string | undefined;
  const flush = () => {
    if (!run.length) return;
    if (run.some((c) => !isTextNode(c) || c.text.trim() !== '')) {
      nodes.push(wrapRun(run));
    } else if (!lifted) nodes.push(...run);
    run = [];
  };
  for (const c of children) {
    if (isAllowed(c)) run.push(c);
    else {
      if (isElementNode(c)) {
        firstType ??= c.type;
        lifted ||= isBlockEl(c);
      }
      flush();
      nodes.push(c);
    }
  }
  flush();
  return { firstType, nodes };
};

const GFM_ALERTS = new Set(['caution', 'important', 'note', 'tip', 'warning']);
const CALLOUT_KEYS = new Set(['children', 'id', 'type', 'variant']);
const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:([ \t]*\n)|$)/i;

const extractGfmAlert = (bq: IrNode) => {
  const [first, ...tail] = bq.children ?? [];
  const fc = first?.type === 'paragraph' ? first.children?.[0] : undefined;
  const val = fc?.type === 'text' ? (fc.value ?? '') : '';
  const m = val ? ALERT_RE.exec(val) : null;
  if (!first || !fc || !m || isEscapedIn(fc, 0, m[0].indexOf(']') + 1)) {
    return null;
  }
  const isBr = !m[2] && first.children?.[1]?.type === 'break';
  if (!m[2] && !isBr && (first.children?.length ?? 0) > 1) return null;
  const rem = val.slice(m[0].length);
  const rest = isBr
    ? (first.children?.slice(2) ?? [])
    : rem
      ? [{ ...fc, value: rem }, ...(first.children?.slice(1) ?? [])]
      : (first.children?.slice(1) ?? []);
  return {
    remaining: rest.length ? [{ ...first, children: rest }, ...tail] : tail,
    variant: m[1].toLowerCase(),
  };
};

const validUtcDate = (y: number, mo: number, d: number, day?: number) => {
  const dt = new Date(Date.UTC(y, mo, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo &&
    dt.getUTCDate() === d &&
    (day === undefined || dt.getUTCDay() === day)
  );
};
const isCanonicalDate = (v: unknown): v is string => {
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  return !!m && validUtcDate(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const DAYS = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ');
const readDateText = (raw: string): string => {
  const s = raw.trim();
  if (!s || isCanonicalDate(s)) return s;
  const m =
    /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}) (\d{4})$/.exec(
      s
    );
  const mo = m ? MONTHS.indexOf(m[2]) : -1;
  return m && validUtcDate(Number(m[4]), mo, Number(m[3]), DAYS.indexOf(m[1]))
    ? `${m[4]}-${String(mo + 1).padStart(2, '0')}-${m[3]}`
    : s;
};

const breaksHeadedLine = (nodes: readonly IrNode[]): boolean =>
  nodes.some((n) => {
    if (n.type === 'break') return true;
    if (n.type === 'html') return (n.value ?? '').includes('\n');
    if (typeof n.value === 'string') return /[\n\r<]/.test(n.value);
    if (
      (n.type === 'link' || n.type === 'image') &&
      (!n.url ||
        /[\0- \u007F]/.test(n.url) ||
        [n.url, n.title ?? '', n.type === 'image' ? (n.alt ?? '') : ''].some(
          (s) => /[\n\r<]/.test(s)
        ) ||
        (n.type === 'link' &&
          n.children?.length === 1 &&
          n.children[0].type === 'text' &&
          [n.url, n.url.replace(/^mailto:/i, '')].includes(
            n.children[0].value ?? ''
          )))
    ) {
      return true;
    }
    return Boolean(n.children && breaksHeadedLine(n.children));
  });

const BUILTIN_MARKS: ReadonlyArray<
  readonly [string, RuleDeclaration | readonly RuleDeclaration[]]
> = [
  ['bold', { node: 'strong' }],
  ['italic', { node: 'emphasis' }],
  ['code', { node: 'inlineCode' }],
  ['strikethrough', [{ node: 'delete' }, { tag: 'del' }]],
  ['underline', { tag: 'u' }],
  ['highlight', { tag: 'mark' }],
  ['kbd', { tag: 'kbd' }],
  [
    'script',
    [
      { tag: 'sub', value: 'sub' },
      { tag: 'sup', value: 'sup' },
    ],
  ],
  ['backgroundColor', { style: 'background-color', tag: 'span' }],
  ['color', { style: 'color', tag: 'span' }],
  ['fontFamily', { style: 'font-family', tag: 'span' }],
  ['fontSize', { style: 'font-size', tag: 'span' }],
];

const blockTagRule = (type: string): RuleDeclaration => ({
  decode: (ctx) => ({
    ...ctx.readTagAttributes().properties,
    children: groupBlocks(ctx.decode(ctx.node.children ?? [], ctx.marks), ctx),
    type,
  }),
  encode: ({ encodeFlow, encodeNodeAttributes, node }) =>
    jsxEl(type, encodeNodeAttributes(), encodeFlow(node.children)),
  priority: 0,
  tag: type,
});

export const addBlockRules = (collector: RuleCollector) => {
  const { fallbackMath, has, pushElement, pushMark, typeOf } = collector;
  for (const [k, m] of BUILTIN_MARKS) if (has(k)) pushMark(k, k, m);
  for (const k of ['columnGroup', 'toc'] as const) {
    if (has(k)) {
      const t = typeOf(k) ?? k;
      pushElement(k, t, [], { tag: t });
    }
  }
  if (has('column')) {
    const t = typeOf('column') ?? 'column';
    pushElement('column', t, ['width'], blockTagRule(t));
  }
  addMediaAndLinkRules(collector);

  if (has('paragraphBorder') || has('paragraphShading')) {
    const type = typeOf('paragraph') ?? 'paragraph';
    pushElement(
      has('paragraphBorder') ? 'paragraphBorder' : 'paragraphShading',
      type,
      ['paragraphBorder', 'paragraphShading'],
      {
        decode: (ctx) => {
          const { attributes: a, properties } = ctx.readTagAttributes();
          const raw = typeof a.style === 'string' ? a.style : undefined;
          const between = a['data-border-between'] === 'true';
          const stroke =
            typeof a['data-paragraph-border'] === 'string'
              ? a['data-paragraph-border']
              : undefined;
          if (!raw && !between && !stroke) return undefined;
          if (raw && isUnsafeStyleAttr(raw)) {
            ctx.report({
              key: 'paragraphShading',
              message: 'Unsafe paragraph style was omitted.',
              reason: 'invalid',
            });
          }
          const ch = ctx.caption(ctx.decode(ctx.node.children ?? []));
          return ch
            ? {
                ...properties,
                ...decodeParaStyle(parseStyleDecls(raw), has, between, stroke),
                children: ch.length ? [...ch] : [{ text: '' }],
                type,
              }
            : undefined;
        },
        encode: ({ encodePhrasing, node, preserve }) => {
          const { between, css, stroke } = encodeParaStyle(node, has);
          const names = Object.keys(css);
          if (!names.length && !between) return undefined;
          const attrs: IrTagAttr[] = [];
          if (names.length) attrs.push(jsxAttr('style', writeCss(css)));
          if (between) {
            attrs.push(jsxAttr('data-border-between', 'true'));
            if (stroke && !names.some((n) => n.startsWith('border-'))) {
              attrs.push(jsxAttr('data-paragraph-border', stroke));
            }
          }
          if (has('paragraphBorder')) preserve('paragraphBorder');
          if (has('paragraphShading')) preserve('paragraphShading');
          const ch = encodePhrasing(node.children);
          return jsxEl('p', attrs, ch.length ? [paraIr(ch)] : []);
        },
        priority: 20,
        tag: 'p',
      }
    );
  }

  if (has('heading')) {
    const type = typeOf('heading') ?? 'heading';
    pushElement('heading', type, ['level'], {
      decode: ({ decode, marks, node, schema }) => {
        if (!isHeadingLevel(node.depth)) return undefined;
        const raw = decode(node.children ?? [], marks);
        const ch = raw.length ? raw : [{ text: '' }];
        return (
          splitDisallowed(
            ch,
            (c) =>
              !isElementNode(c) ||
              Boolean(schema.element(c.type)?.behavior?.inline),
            () => true,
            (run) => ({ children: run, level: node.depth, type })
          )?.nodes ?? { children: ch, level: node.depth, type }
        );
      },
      encode: ({ encodePhrasing, node, preserve }) => {
        preserve('level');
        return {
          children: encodePhrasing(node.children),
          depth: isHeadingLevel(node.level) ? node.level : 1,
          type: 'heading',
        };
      },
      node: 'heading',
    });
  }

  if (has('blockquote')) {
    const type = typeOf('blockquote') ?? 'blockquote';
    pushElement('blockquote', type, [], {
      decode: (ctx) => ({
        children: groupBlocks(
          ctx.node.children?.length
            ? ctx.decode(ctx.node.children, ctx.marks)
            : [],
          ctx
        ),
        type,
      }),
      encode: (ctx) => ({
        children: ctx.encodeFlow(groupBlocks(ctx.node.children, ctx)),
        type: 'blockquote',
      }),
      node: 'blockquote',
    });
  }

  if (has('horizontalRule')) {
    const type = typeOf('horizontalRule') ?? 'horizontalRule';
    pushElement('horizontalRule', type, [], {
      decode: () => ({ children: [{ text: '' }], type }),
      encode: () => ({ type: 'thematicBreak' }),
      node: 'thematicBreak',
    });
  }

  if (has('codeBlock')) {
    const type = typeOf('codeBlock') ?? 'codeBlock';
    pushElement('codeBlock', type, ['language', 'meta'], {
      decode: ({ node }) => ({
        ...(node.lang ? { language: node.lang } : {}),
        ...(node.meta ? { meta: node.meta } : {}),
        children: [{ text: node.value || '' }],
        type,
      }),
      encode: ({ node, preserve }) => {
        const lang = [node.language, node.lang].find(
          (v): v is string => typeof v === 'string'
        );
        preserve('language');
        if (lang) preserve('meta');
        return {
          ...(lang ? { lang } : {}),
          ...(lang && typeof node.meta === 'string' && node.meta
            ? { meta: node.meta }
            : {}),
          type: 'code',
          value: node.children.some(isElementNode)
            ? node.children.map((c) => nodeText(c)).join('\n')
            : nodeText(node),
        };
      },
      node: 'code',
    });
  }

  if (has('list') && has('paragraph')) {
    pushElement(
      'list',
      typeOf('paragraph') ?? 'paragraph',
      [
        'listType',
        'listId',
        'listStart',
        'listRestart',
        'listStyle',
        'checked',
        'indent',
      ],
      {
        decode: (ctx) =>
          decodeListMarkdown(ctx, {
            checked: 'list:element:checked',
            listId: 'list:element:listId',
            listStart: 'list:element:listStart',
            listType: 'list:element:listType',
          }),
        node: 'list',
        priority: 40,
      }
    );
  }

  if (has('callout')) {
    const type = typeOf('callout') ?? 'callout';
    pushElement(
      'callout',
      type,
      ['variant', 'icon', 'backgroundColor', 'actions'],
      [
        {
          decode: (ctx) => {
            const alert = extractGfmAlert(ctx.node);
            return alert
              ? {
                  children: groupBlocks(
                    alert.remaining.length
                      ? ctx.decode(alert.remaining, ctx.marks)
                      : [],
                    ctx
                  ),
                  type,
                  variant: alert.variant,
                }
              : undefined;
          },
          encode: ({ encodeFlow, node, preserve, registry }) => {
            const { variant } = node;
            if (
              typeof variant !== 'string' ||
              !GFM_ALERTS.has(variant) ||
              Object.keys(node).some(
                (k) => !CALLOUT_KEYS.has(k) && node[k] !== undefined
              )
            ) {
              return undefined;
            }
            const first = node.children[0];
            const firstEmpty =
              isElementNode(first) &&
              first.type === getMarkdownParagraphType(registry) &&
              Object.keys(first).every(
                (k) => k === 'children' || k === 'id' || k === 'type'
              ) &&
              first.children.length === 1 &&
              isTextNode(first.children[0]) &&
              first.children[0].text === '' &&
              Object.keys(first.children[0]).length === 1;
            if (node.children.length > 1 && firstEmpty) return undefined;
            const marker = `[!${variant.toUpperCase()}]`;
            const mk = (value: string) =>
              markGfmAlertText({ type: 'text', value });
            preserve('variant');
            if (node.children.length === 1 && firstEmpty) {
              return { children: [paraIr([mk(marker)])], type: 'blockquote' };
            }
            const [fb, ...rest] = encodeFlow(node.children);
            return {
              children:
                fb?.type === 'paragraph' &&
                fb.children?.length &&
                fb.children[0].type !== 'html' &&
                fb.children[0].type !== 'break'
                  ? [
                      { ...fb, children: [mk(`${marker}\n`), ...fb.children] },
                      ...rest,
                    ]
                  : [paraIr([mk(marker)]), ...(fb ? [fb, ...rest] : [])],
              type: 'blockquote',
            };
          },
          node: 'blockquote',
          priority: 5,
        },
        blockTagRule(type),
      ]
    );
  }

  for (const [key, irType, isDef] of [
    ['footnoteDefinition', 'footnoteDefinition', true],
    ['footnote', 'footnoteReference', false],
  ] as const) {
    if (!has(key)) continue;
    const type = typeOf(key) ?? irType;
    pushElement(key, type, ['ref'], {
      decode: (ctx) => {
        const ref = ctx.node.label ?? ctx.node.identifier;
        return isNonBlank(ref)
          ? {
              children: isDef
                ? groupBlocks(
                    ctx.node.children?.length
                      ? ctx.decode(ctx.node.children, ctx.marks)
                      : [],
                    ctx,
                    false
                  )
                : [{ text: '' }],
              ref,
              type,
            }
          : undefined;
      },
      encode: ({ encodeFlow, node, preserve }) => {
        preserve('ref');
        return {
          ...(isDef ? { children: encodeFlow(node.children) } : {}),
          identifier: typeof node.ref === 'string' ? node.ref : '',
          type: irType,
        };
      },
      node: irType,
    });
  }

  for (const [key, irType] of [
    ['equation', 'math'],
    ['inlineEquation', 'inlineMath'],
  ] as const) {
    if (has(key)) {
      const type = typeOf(key) ?? key;
      pushElement(key, type, ['latex'], {
        decode: ({ marks, node }) => ({
          children: [{ ...(key === 'inlineEquation' ? marks : {}), text: '' }],
          latex: node.value ?? '',
          type,
        }),
        encode: ({ node, preserve }) => {
          preserve('latex');
          const val = [node.latex, node.texExpression, node.tex].find(
            (v): v is string => typeof v === 'string'
          );
          return { type: irType, value: val ?? '' };
        },
        node: irType,
      });
    } else if (fallbackMath) {
      pushElement(key, key, ['latex', 'tex'], {
        decode: ({ marks, node }) => ({
          children: [{ ...(key === 'inlineEquation' ? marks : {}), text: '' }],
          latex: node.value ?? '',
          tex: node.value ?? '',
          type: key,
        }),
        node: irType,
      });
    }
  }

  if (has('date')) {
    const type = typeOf('date') ?? 'date';
    pushElement('date', type, ['value'], {
      decode: ({ node, readTagAttributes }) => {
        const { attributes, properties } = readTagAttributes();
        const fc = node.children?.[0];
        const value =
          typeof attributes.text === 'string'
            ? attributes.text
            : readDateText(
                typeof properties.value === 'string'
                  ? properties.value
                  : fc?.type === 'text'
                    ? (fc.value ?? '')
                    : ''
              );
        return value.trim()
          ? { children: [{ text: '' }], type, value }
          : undefined;
      },
      encode: ({ encodeAttributes, node, preserve }) => {
        if (isCanonicalDate(node.value)) {
          return jsxEl(type, encodeAttributes({ value: node.value }), [], true);
        }
        preserve('value');
        const val = typeof node.value === 'string' ? node.value : '';
        return jsxEl(type, [jsxAttr('text', val)], [], true);
      },
      tag: type,
    });
  }

  if (has('detailsSummary')) {
    const type = typeOf('detailsSummary') ?? 'summary';
    pushElement('detailsSummary', type, ['level'], {
      decode: ({
        caption,
        decode,
        isInline,
        node,
        readTagAttributes,
        report,
        schema,
      }) => {
        const [p, ...rest] = node.children ?? [];
        const phr =
          p?.type === 'paragraph' && !rest.length ? (p.children ?? []) : [];
        const lvl =
          phr.length > 1 && phr[0]?.type === 'html'
            ? Number(/^<h([1-6])>$/i.exec(phr[0].value ?? '')?.[1])
            : undefined;
        const headed =
          isHeadingLevel(lvl) &&
          phr.at(-1)?.type === 'html' &&
          phr.at(-1)?.value?.toLowerCase() === `</h${lvl}>`;
        const { properties } = readTagAttributes();
        const decoded = decode(
          headed ? [paraIr(phr.slice(1, -1))] : (node.children ?? [])
        );
        let children = caption(decoded);
        if (!children) {
          const out: Descendant[] = [];
          let droppedVoid = false;
          let keptAlt = false;
          const pushBr = () => {
            const prev = out.at(-1);
            if (!prev) return;
            if (isTextNode(prev)) {
              out[out.length - 1] = { ...prev, text: `${prev.text}\n` };
            } else out.push({ text: '\n' });
          };
          const walk = (list: readonly Descendant[]) => {
            for (const c of list) {
              if (isTextNode(c) || isInline(c)) out.push(c);
              else if (isElementNode(c)) {
                const b = schema.element(c.type)?.behavior;
                if (b?.void || b?.object) {
                  droppedVoid = true;
                  const alt = isNonBlank(c.alt)
                    ? c.alt.trim()
                    : isNonBlank(c.url)
                      ? c.url.trim()
                      : '';
                  if (alt) {
                    pushBr();
                    out.push({ text: alt });
                    keptAlt = true;
                  }
                } else {
                  pushBr();
                  walk(c.children);
                }
              }
            }
          };
          walk(decoded);
          report(
            droppedVoid
              ? {
                  action: keptAlt ? 'replaced' : 'dropped',
                  kind: 'element',
                  message: `<${type}> cannot contain block media or void elements.`,
                  nodeType: type,
                }
              : {
                  action: 'unwrapped',
                  kind: 'property',
                  message: `<${type}> block boundaries were flattened into line breaks.`,
                  nodeType: type,
                }
          );
          children = out.length ? out : [{ text: '' }];
        }
        const level = headed ? lvl : properties.level;
        return {
          ...(isHeadingLevel(level) ? { level } : {}),
          children: [...children],
          type,
        };
      },
      encode: ({
        encodeNodeAttributes,
        encodePhrasing,
        node,
        preserve,
        readPlainInline,
      }) => {
        const content =
          readPlainInline(node.children) === ''
            ? []
            : encodePhrasing(node.children);
        const level = typeof node.level === 'number' ? node.level : undefined;
        const headed = Boolean(level) && !breaksHeadedLine(content);
        const phr: IrNode[] = headed
          ? [
              { type: 'html', value: `<h${level}>` },
              ...content,
              { type: 'html', value: `</h${level}>` },
            ]
          : content;
        if (node.level) preserve('level');
        return jsxEl(
          type,
          encodeNodeAttributes().filter(
            (a) => !headed || !('name' in a && a.name === 'level')
          ),
          phr.length ? [paraIr(phr)] : []
        );
      },
      tag: type,
    });
  }

  if (has('details')) {
    const type = typeOf('details') ?? 'details';
    pushElement('details', type, [], {
      decode: (ctx) => {
        const sumType = ctx.registry.type('detailsSummary') ?? 'summary';
        const pType = ctx.registry.type('paragraph') ?? 'paragraph';
        const { properties } = ctx.readTagAttributes();
        const decoded = groupBlocks(
          ctx.decode(ctx.node.children ?? []),
          ctx,
          false,
          false,
          pType
        );
        let summary: Descendant | undefined;
        const body: Descendant[] = [];
        for (const c of decoded) {
          if (isElementNode(c) && c.type === sumType) {
            if (!summary) summary = c;
            else {
              ctx.report({
                action: 'replaced',
                kind: 'property',
                message: `Extra <${sumType}> inside <${type}> was converted to a paragraph.`,
                nodeType: sumType,
              });
              body.push({ children: c.children, type: pType });
            }
          } else body.push(c);
        }
        return {
          ...properties,
          children: [
            summary ?? { children: [{ text: '' }], type: sumType },
            ...(body.length
              ? body
              : [{ children: [{ text: '' }], type: pType }]),
          ],
          type,
        };
      },
      encode: ({ encodeFlow, encodeNodeAttributes, node }) =>
        jsxEl(type, encodeNodeAttributes(), encodeFlow(node.children)),
      tag: type,
    });
  }
};
