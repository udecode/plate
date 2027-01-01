import type { EditorSchema, Json, NodeJSON } from '../../core';
import { isObj, isString } from '../../core/plugin-utils';
import { type Css, NO_CSS } from './read';
import { isUnsafeCssValue } from './spec';

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const BORDER_RE = /^([\d.]+)(px|pt)\s+(solid|dashed|dotted|double)\s+(.+)$/;
const normFont = (v: string) =>
  v
    .split(',')
    .map((p) => {
      const t = p.trim();
      const s = /^'([^']+)'$/.exec(t);
      return s
        ? /\s/.test(s[1])
          ? `"${s[1]}"`
          : s[1]
        : t.replace(/^([\w-]+(?: [\w-]+)+)$/, '"$1"');
    })
    .join(', ');

const px = (n: string, u: string) => Number(n) * (u === 'pt' ? 4 / 3 : 1);
export function encodeParagraphStyle(
  node: Readonly<Record<string, unknown>>,
  keys: { has: (k: string) => boolean }
) {
  const css: Record<string, string> = {};
  let [between, stroke]: [boolean, string | undefined] = [false, undefined];
  const b =
    keys.has('paragraphBorder') && isObj(node.paragraphBorder)
      ? node.paragraphBorder
      : null;
  if (b) {
    stroke = `${typeof b.width === 'number' ? b.width : 1}px ${isString(b.style) && /^(?:solid|dashed|dotted|double)$/.test(b.style) ? b.style : 'solid'} ${isString(b.color) && !isUnsafeCssValue(b.color) ? b.color : 'currentColor'}`;
    for (const s of SIDES) if (b[s]) css[`border-${s}`] = stroke;
    if (typeof b.padding === 'number') css.padding = `${b.padding}px`;
    between = Boolean(b.between);
  }
  if (
    keys.has('paragraphShading') &&
    isString(node.paragraphShading) &&
    !isUnsafeCssValue(node.paragraphShading)
  ) {
    css['background-color'] = node.paragraphShading;
  }
  return { between, css, stroke };
}

function decodeParagraphStyle(
  css: Css,
  keys: { has: (k: string) => boolean },
  between: boolean,
  betweenStroke?: string
) {
  if (css === NO_CSS && !between) return {};
  const props: Record<string, unknown> = {};
  const bg = css['background-color'];
  if (keys.has('paragraphShading') && bg && bg !== 'transparent') {
    props.paragraphShading = bg;
  }
  if (keys.has('paragraphBorder')) {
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
          width: px(m[1], m[2]),
        });
      }
    }
    if (border.width) {
      if (between) border.between = true;
      const pad = /^([\d.]+)(px|pt)$/.exec(css.padding ?? '');
      if (pad) border.padding = px(pad[1], pad[2]);
      props.paragraphBorder = border;
    }
  }
  return props;
}

export const styles = {
  color: 'color',
  backgroundColor: 'background-color',
  fontFamily: 'font-family',
  fontSize: 'font-size',
};

const spacing = [
  ['spaceBefore', 'space-before'],
  ['spaceAfter', 'space-after'],
];

function createStyleDecoder(
  source: string,
  { known, schema }: { known: ReadonlySet<string>; schema?: EditorSchema },
  enhanced: object | undefined,
  report?: (el: Element, key: string, kind: 'style') => void
) {
  const sheets = /data-sheets-/i.test(source);
  const docs = /docs-internal-guid/i.test(source);
  const office = enhanced && !report;
  return (
    el: Element,
    type: string | undefined,
    css: Css,
    props: Record<string, Json>,
    set: (key: string, value: Json) => void,
    read: (key: string) => string | null
  ) => {
    const tag = el.localName;
    if (tag === 'sup' || tag === 'sub') set('script', tag);
    if (!el.hasAttributes()) return;
    const heading = docs
      ? Number(el.closest('h1,h2,h3,h4,h5,h6')?.localName[1] ?? 0)
      : 0;
    const align = css['vertical-align'];
    if (align === 'super' || align === 'sub') {
      set('script', align === 'super' ? 'sup' : 'sub');
    }
    for (const [key, prop] of Object.entries(styles)) {
      const value = css[prop];
      if (!value || value === 'transparent') continue;
      if (
        (docs || sheets) &&
        ((key === 'fontFamily' && /^arial(?:,\s*sans-serif)?$/i.test(value)) ||
          (key === 'fontSize' &&
            value ===
              (sheets
                ? '10pt'
                : ['11pt', '20pt', '16pt', '14pt', '12pt', '11pt', '11pt'][
                    heading
                  ])) ||
          (key === 'color' && /^(?:#000000|rgb\(0,\s*0,\s*0\))$/i.test(value)))
      ) {
        continue;
      }
      if (!report && type === 'heading' && key !== 'fontSize') continue;
      if (
        !report &&
        (css['-webkit-text-stroke-width'] || css['font-variant-ligatures']) &&
        ((key === 'fontFamily' &&
          /^(?:Times|"?Times New Roman"?|-webkit-standard)$/i.test(value)) ||
          (key === 'fontSize' && value === 'medium') ||
          (key === 'color' &&
            value === 'rgb(0, 0, 0)' &&
            !css['background-color']))
      ) {
        continue;
      }
      set(key, key === 'fontFamily' && office ? normFont(value) : value);
    }
    if (!type) return;
    if (known.has('pageFlow')) {
      const keep = el.getAttribute('data-editor-keep-with-next');
      if (keep !== null || css['break-after'] === 'avoid') {
        props.keepWithNext = keep !== 'false';
      }
    }
    if (el.localName === 'p') {
      Object.assign(
        props,
        decodeParagraphStyle(
          css,
          known,
          (read('paragraph-border-between') ??
            el.getAttribute('data-editor-paragraph-border-between')) === 'true',
          read('paragraph-border-stroke') ?? undefined
        )
      );
      if (props.paragraphShading) set('backgroundColor', false);
    }
    const textBlock = type === 'paragraph' || type === 'heading';
    const allowed = (key: string, fallback: boolean) =>
      schema?.properties
        .get(key)
        ?.some(
          (spec) =>
            !spec.exclude?.includes(type) &&
            (spec.targets?.includes(type) ?? fallback)
        ) ?? fallback;
    if (
      (known.has('textAlign') || known.has('align')) &&
      allowed('textAlign', textBlock)
    ) {
      const a = css['text-align']?.replace(/^-(?:webkit|moz)-/, '');
      if (a && /^(left|right|center|justify|start|end)$/.test(a)) {
        props.textAlign = a;
      } else if (a) report?.(el, 'textAlign', 'style');
    }
    if (known.has('lineHeight')) {
      const block = !schema?.nodes.get(type)?.inline;
      const h = css['line-height'];
      if (h && allowed('lineHeight', textBlock || (!!report && block))) {
        const m = /^([\d.]+)(%|em)?$/.exec(h);
        if (m && Number(m[1]) > 0) {
          props.lineHeight = Number(m[1]) / (m[2] === '%' ? 100 : 1);
        } else report?.(el, 'lineHeight', 'style');
      }
      for (const [k, name] of spacing) {
        const value = read(name);
        if (value !== null && Number(value) >= 0 && allowed(k, block)) {
          props[k] = Math.min(1000, Number(value));
        }
      }
    }
  };
}

export const htmlStyleCodec = {
  reader: createStyleDecoder,
  attrs(n: NodeJSON, attrs: Record<string, unknown>) {
    for (const [key, name] of spacing) {
      attrs[`data-editor-html-${name}`] = n[key];
    }
  },
  write(
    n: NodeJSON,
    text: string,
    tag: (name: string, attr: Record<string, unknown>, body: string) => string
  ) {
    let css = '';
    for (const [key, prop] of Object.entries(styles)) {
      if (typeof n[key] === 'string') css += `${prop}:${n[key]};`;
    }
    const styled = css ? tag('span', { style: css }, text) : text;
    return n.script === 'sub' || n.script === 'sup'
      ? tag(n.script, {}, styled)
      : styled;
  },
};
