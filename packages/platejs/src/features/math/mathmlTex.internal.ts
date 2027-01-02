import {
  once,
  tables,
  environments,
  withoutPrototype,
  MATHML_TEX_ARROW_LABEL_SIGNATURE,
  type MathmlTexBySignature,
  type MathmlTexEnvironment,
  type MathmlTexName,
} from './mathmlTexSymbols.internal';
import {
  type MathmlElementLike,
  type MathmlTex,
  type Context,
  type Operator,
  type Tex,
  RefusalError,
  refuse,
  INVISIBLE_OPERATOR,
  FENCE_TEXT,
  LARGE_OPERATOR_TEXT,
  TALL_TAGS,
  PRESENTATION_ENCODING,
  attributesOf,
  signatureOf,
  signature,
  without,
  readOrRefuse,
  childrenOf,
  exactly,
  isLeaf,
  textOf,
  isFunctionApplication,
  pick,
  join,
  group,
  unit,
  argument,
  optional,
  scriptArgument,
  base,
  scriptContext,
  roundTripEm,
  styleEmScale,
  styledContext,
  emWidth,
  character,
  tokenAttributes,
  textRun,
  color,
  leaf,
  mtext,
  mspace,
  knownOperator,
  customOperator,
  nameOperator,
} from './mathmlTokens.internal';

export type {
  MathmlAttrLike,
  MathmlElementLike,
  MathmlNodeLike,
  MathmlTex,
  MathmlTexChoice,
  MathmlTexLoss,
} from './mathmlTokens.internal';
type MathmlRule = (element: MathmlElementLike, context: Context) => Tex;
const byArgumentFreeFirstThenDisplayOnlyLast = (
  [, a]: readonly [string, MathmlTexEnvironment],
  [, b]: readonly [string, MathmlTexEnvironment]
) =>
  Number(a.argument !== '') - Number(b.argument !== '') ||
  Number(a.display) - Number(b.display);

const environmentList =
  /*#__PURE__*/
  once(() => {
    const sorted = Object.entries(environments()).toSorted(
      byArgumentFreeFirstThenDisplayOnlyLast
    );
    return {
      sorted,
      depth: Math.max(
        ...sorted.map(([, { table }]) => table.split('>').length - 1)
      ),
    };
  });
const CHAIN_DEPTHS = new WeakMap<MathmlTexBySignature, number>();

const wrapped = (
  element: MathmlElementLike,
  table: MathmlTexBySignature,
  context: Context
): Tex | undefined => {
  let longestChain = CHAIN_DEPTHS.get(table);
  if (longestChain === undefined) {
    longestChain = Math.max(
      ...Object.keys(table).map((key) => key.split('>').length)
    );
    CHAIN_DEPTHS.set(table, longestChain);
  }
  const links = [element];
  for (
    let last = element;
    links.length < longestChain && last.children.length === 1;
  ) {
    last = last.children[0];
    links.push(last);
  }
  for (let depth = links.length; depth > 0; depth--) {
    const key = links.slice(0, depth).map(signature).join('>');
    const name = table[key];
    if (name === undefined) continue;
    const innermost = links[depth - 1];
    const inner = links
      .slice(0, depth)
      .reduce(
        (at, link) =>
          link.localName === 'mstyle' ? styledContext(link, at) : at,
        context
      );
    const body =
      isLeaf(innermost) && innermost.localName === 'mtext'
        ? textRun(innermost, textOf(innermost), inner)
        : row(childrenOf(innermost), inner).tex;
    return unit(`${pick(name, context)}{${body}}`);
  }
  return undefined;
};

const operatorName = (
  identifier: MathmlElementLike,
  context: Context
): Tex | undefined => {
  const attributes = tokenAttributes(identifier);
  const leafText = isLeaf(identifier) ? textOf(identifier) : undefined;
  const named =
    leafText === undefined
      ? undefined
      : tables().math[signature(identifier)]?.[leafText];
  const operator = knownOperator(named);
  if (operator) return { ...unit(operator.tex), operator };
  if (attributes.size === 1 && attributes.get('mathvariant') === 'normal') {
    // KaTeX joins the letters of a name into one `mi`, with a thin space
    // where the name had `\,`.
    const body =
      leafText === undefined
        ? row(childrenOf(identifier), context).tex
        : join(
            Array.from(leafText, (ch) =>
              ch === '\u2009' ? '\\,' : character(identifier, 'mi', ch, context)
            )
          );
    const custom = customOperator(body);
    return { ...unit(custom.tex), operator: custom };
  }
  return undefined;
};

const operatorOf = (
  element: MathmlElementLike,
  context: Context
): Operator | undefined => {
  const tag = element.localName;
  if ((tag === 'mo' || tag === 'mi') && isLeaf(element)) {
    const text = textOf(element);
    const attributes = without(tokenAttributes(element), 'movablelimits');
    const named = tables().math[signatureOf(tag, attributes)]?.[text];
    const operator = knownOperator(named);
    if (operator) return operator;
    if (tag === 'mo' && attributes.size === 0) {
      return nameOperator(element, text, context);
    }
    return undefined;
  }
  if (tag === 'mrow' && element.children.length === 2) {
    const [identifier, application] = Array.from(element.children);
    if (identifier.localName === 'mi' && isFunctionApplication(application)) {
      return operatorName(identifier, context)?.operator;
    }
  }
  if (tag === 'mo' && attributesOf(element).size === 0) {
    const tex = `\\mathop{${row(childrenOf(element), context).tex}}`;
    return { displayLimits: false, limitsTex: tex, tex };
  }
  return undefined;
};

const settlePairs = (pieces: Tex[], context: Context) => {
  const counts = new Map<MathmlTexName, number>();
  for (const piece of pieces) {
    if (piece.positionalPair) {
      counts.set(
        piece.positionalPair[0],
        (counts.get(piece.positionalPair[0]) ?? 0) + 1
      );
    }
  }
  const seen = new Map<MathmlTexName, number>();
  return pieces.map((piece) => {
    if (!piece.positionalPair) return piece;
    const [open, close] = piece.positionalPair;
    const index = seen.get(open) ?? 0;
    seen.set(open, index + 1);
    if (index % 2 === 1) return { tex: close, unit: true };
    if (index === (counts.get(open) ?? 0) - 1) {
      context.picks.set(open, { name: open, others: [close] });
    }
    return { tex: open, unit: true };
  });
};

const isBareFence = (element: MathmlElementLike) =>
  element.localName === 'mo' &&
  isLeaf(element) &&
  element.getAttribute('stretchy') === null &&
  FENCE_TEXT.has(textOf(element));

const isTall = (element: MathmlElementLike): boolean => {
  if (TALL_TAGS.has(element.localName)) return true;
  const [first] = Array.from(element.children);
  if (/^m(?:sub|sup|subsup|under|over|underover)$/u.test(element.localName)) {
    return first !== undefined && isTall(first);
  }
  return (
    element.localName === 'mo' &&
    isLeaf(element) &&
    LARGE_OPERATOR_TEXT.has(textOf(element))
  );
};

const row = (elements: readonly MathmlElementLike[], context: Context): Tex => {
  const pieces: Tex[] = [];
  for (let index = 0; index < elements.length; index++) {
    const element = elements[index];
    if (
      element.localName === 'mo' &&
      isLeaf(element) &&
      INVISIBLE_OPERATOR.test(textOf(element))
    ) {
      continue;
    }
    if (
      element.localName === 'mi' &&
      isFunctionApplication(elements[index + 1])
    ) {
      pieces.push(operatorName(element, context) ?? convert(element, context));
      index += 1;
      continue;
    }
    pieces.push(convert(element, context));
  }
  if (elements.some(isBareFence) && elements.some(isTall)) {
    context.lost.add('stretch');
  }
  const settled = settlePairs(pieces, context).filter(
    (piece) => piece.tex !== ''
  );
  if (settled.length === 1) return settled[0];
  return {
    tex: join(settled.map((piece) => piece.tex)),
    unit: settled.length === 0,
  };
};

const FENCE = 'mo fence="true"';
const MIDDLE = 'mo fence="true" lspace="0.05em" rspace="0.05em"';

const CLOSING_BARS: Readonly<Record<string, string>> = withoutPrototype({
  '\\lVert': '\\rVert',
  '\\lvert': '\\rvert',
});

const delimiter = (text: string, context: Context, closing = false) => {
  if (text === '') return '.';
  const named = tables().delimiters[text];
  if (named === undefined) {
    context.lost.add('stretch');
    return '.';
  }
  const name = pick(named, context);
  return (closing && CLOSING_BARS[name]) || name;
};

const fenced = (
  children: readonly MathmlElementLike[],
  context: Context
): Tex | undefined => {
  const isFence = (element: MathmlElementLike | undefined) =>
    element !== undefined && isLeaf(element) && signature(element) === FENCE;
  const open = isFence(children[0]) ? children[0] : undefined;
  const last = children.at(-1);
  const close =
    children.length > (open ? 1 : 0) && isFence(last) ? last : undefined;
  if (!open && !close) return undefined;
  const inner = children.slice(open ? 1 : 0, close ? -1 : undefined);
  const [opening, closing] = [open, close].map((fence) =>
    fence === undefined ? '' : textOf(fence)
  );
  if (inner.length === 1) {
    const environment = environmentOf(inner[0], opening, closing, context);
    if (environment !== undefined) return environment;
  }
  const parts = ['\\left', delimiter(opening, context)];
  let run: MathmlElementLike[] = [];
  const flush = () => {
    parts.push(row(run, context).tex);
    run = [];
  };
  for (const element of inner) {
    if (isLeaf(element) && signature(element) === MIDDLE) {
      flush();
      parts.push('\\middle', delimiter(textOf(element), context));
    } else {
      run.push(element);
    }
  }
  flush();
  parts.push('\\right', delimiter(closing, context, true));
  return unit(join(parts));
};

const SIGNATURE_ATTRIBUTE = /(\S+)="([^"]*)"/gu;

const fitsTable = (
  table: MathmlElementLike,
  expected: string,
  kind: MathmlTexEnvironment['argument'],
  columns: number
) => {
  const want = new Map(
    Array.from(expected.matchAll(SIGNATURE_ATTRIBUTE), ([, name, value]) => [
      name,
      value,
    ])
  );
  const have = attributesOf(table);
  if (kind === 'columns') {
    want.delete('columnalign');
    have.delete('columnalign');
  }
  if (want.size !== have.size) return false;
  return [...have].every(([name, value]) => {
    const period = want.get(name)?.split(' ');
    if (period === undefined) return false;
    if (!name.startsWith('column')) return value === want.get(name);
    if (value === '') return columns < 2;
    const items = value.split(' ');
    // KaTeX writes one value per column or per gap, or just the repeating
    // unit, as `alignat` writes its spacing.
    return (
      (items.length >= columns - 1 || items.length === period.length) &&
      items.every((item, index) => item === period[index % period.length])
    );
  });
};

type Cell = {
  readonly parts: readonly MathmlElementLike[];
  readonly style?: MathmlElementLike;
};

const environmentCells = (
  table: MathmlElementLike,
  environment: MathmlTexEnvironment
) => {
  const [before, after] = environment.glue;
  const depth = environment.cell.split('>').length;
  const rows: Cell[][] = [];
  let columns: number | undefined;
  for (const tableRow of childrenOf(table)) {
    if (tableRow.localName !== 'mtr') return undefined;
    let cells = childrenOf(tableRow);
    const glue = (cell: MathmlElementLike | undefined, key: string) =>
      cell !== undefined &&
      cell.localName === 'mtd' &&
      signature(cell) === key &&
      cell.children.length === 0;
    if (!before.every((key, index) => glue(cells[index], key))) {
      return undefined;
    }
    cells = cells.slice(before.length);
    if (after.length > 0) {
      const tail = cells.slice(-after.length);
      if (!after.every((key, index) => glue(tail[index], key))) {
        return undefined;
      }
      cells = cells.slice(0, -after.length);
    }
    if (columns !== undefined && cells.length !== columns) refuse(table);
    columns = cells.length;
    const texts: Cell[] = [];
    for (const [index, cell] of cells.entries()) {
      const chain = [cell];
      let inside = cell;
      while (chain.length < depth && inside.children.length === 1) {
        inside = inside.children[0];
        chain.push(inside);
      }
      if (chain.map(signature).join('>') !== environment.cell) return undefined;
      let parts = childrenOf(inside);
      const [only] = parts;
      if (
        environment.leads &&
        index % 2 === 1 &&
        parts.length === 1 &&
        only.localName === 'mrow'
      ) {
        const [lead] = Array.from(only.children);
        if (only.childNodes.length === 0) parts = [];
        else if (lead?.localName === 'mrow' && lead.childNodes.length === 0) {
          parts = Array.from(only.children).slice(1);
        }
      }
      texts.push({
        parts,
        style: chain.findLast((link) => link.localName === 'mstyle'),
      });
    }
    rows.push(texts);
  }
  return { columns: columns ?? 0, rows };
};

const cellTex = ({ parts, style }: Cell, context: Context) => {
  const cell = { ...context, displayStyle: false };
  const inner = style === undefined ? cell : styledContext(style, cell);
  const content = row(parts, inner);
  return content.unbraced ?? content.tex;
};

const COLUMN_LETTERS: Readonly<Record<string, string>> = withoutPrototype({
  center: 'c',
  left: 'l',
  right: 'r',
});

const environmentArgument = (
  environment: MathmlTexEnvironment,
  table: MathmlElementLike,
  columns: number
) => {
  if (environment.argument === 'pairs') return `{${Math.ceil(columns / 2)}}`;
  if (environment.argument === '') return '';
  const aligns = (table.getAttribute('columnalign') ?? 'center').split(' ');
  return `{${Array.from({ length: columns }, (_, index) => COLUMN_LETTERS[aligns[Math.min(index, aligns.length - 1)]] ?? 'c').join('')}}`;
};

const environmentOf = (
  element: MathmlElementLike,
  open: string,
  close: string,
  context: Context
): Tex | undefined => {
  const links: MathmlElementLike[] = [];
  let table = element;
  while (table.localName !== 'mtable') {
    if (
      links.length === environmentList().depth ||
      table.children.length !== 1
    ) {
      return undefined;
    }
    links.push(table);
    table = table.children[0];
  }
  const outer = links.map(signature).join('>');
  const width = table.firstElementChild?.children.length ?? 0;
  for (const [name, environment] of environmentList().sorted) {
    const chain = environment.table.split('>');
    const own = chain.pop() ?? '';
    const columns =
      width - environment.glue[0].length - environment.glue[1].length;
    if (
      chain.join('>') !== outer ||
      !fitsTable(table, own, environment.argument, columns) ||
      environment.open !== open ||
      environment.close !== close ||
      (environment.display && !context.block)
    ) {
      continue;
    }
    const body = environmentCells(table, environment);
    if (body === undefined) continue;
    const tex = body.rows
      .map((cells) => cells.map((cell) => cellTex(cell, context)).join(' & '))
      .join(' \\\\ ');
    return unit(
      `\\begin{${name}}${environmentArgument(environment, table, body.columns)}${tex}\\end{${name}}`
    );
  }
  return undefined;
};

const tagged = (
  table: MathmlElementLike,
  context: Context
): Tex | undefined => {
  if (signature(table) !== 'mtable width="100%"') return undefined;
  const rows = childrenOf(table);
  if (rows.length !== 1) return undefined;
  const cells = childrenOf(rows[0]);
  const [left, body, right, label] = cells;
  const spacer = (cell: MathmlElementLike | undefined) =>
    cell !== undefined &&
    signature(cell) === 'mtd width="50%"' &&
    cell.children.length === 0;
  if (cells.length !== 4 || !spacer(left) || !spacer(right)) return undefined;
  const labelParts = childrenOf(label);
  const [text] = labelParts;
  if (labelParts.length !== 1 || text.localName !== 'mtext' || !isLeaf(text)) {
    return undefined;
  }
  // KaTeX numbers only display math.
  if (!context.block) {
    context.lost.add('label');
    return row(childrenOf(body), context);
  }
  const name = textOf(text);
  const tag = /^\(.*\)$/u.test(name)
    ? `\\tag{${textRun(text, name.slice(1, -1), context)}}`
    : `\\tag*{${textRun(text, name, context)}}`;
  return unit(join([tag, row(childrenOf(body), context).tex]));
};

const matrix = (table: MathmlElementLike, context: Context): Tex => {
  const attributes = readOrRefuse(table, [
    'columnalign',
    'columnlines',
    'columnspacing',
    'frame',
    'rowalign',
    'rowlines',
    'rowspacing',
    'width',
  ]);
  if (attributes.size > 0) context.lost.add('spacing');
  const cellsContext = { ...context, displayStyle: false };
  const rows: string[] = [];
  let columns: number | undefined;
  for (const tableRow of childrenOf(table)) {
    if (tableRow.localName !== 'mtr' && tableRow.localName !== 'mlabeledtr') {
      refuse(tableRow);
    }
    readOrRefuse(tableRow, ['columnalign', 'rowalign']);
    let cells = childrenOf(tableRow);
    if (tableRow.localName === 'mlabeledtr') {
      context.lost.add('label');
      cells = cells.slice(1);
    }
    if (columns !== undefined && cells.length !== columns) refuse(table);
    columns = cells.length;
    rows.push(
      cells
        .map((cell) => {
          if (cell.localName !== 'mtd') refuse(cell);
          if (
            readOrRefuse(cell, [
              'columnalign',
              'columnspan',
              'rowalign',
              'rowspan',
            ]).size > 0
          ) {
            context.lost.add('spacing');
          }
          return row(childrenOf(cell), cellsContext).tex;
        })
        .join(' & ')
    );
  }
  return unit(`\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`);
};

const style = (element: MathmlElementLike, context: Context): Tex => {
  const environment = environmentOf(element, '', '', context);
  if (environment !== undefined) return environment;
  const attributes = readOrRefuse(element, [
    'displaystyle',
    'mathbackground',
    'mathcolor',
    'mathsize',
    'scriptlevel',
  ]);
  const children = childrenOf(element);
  if (
    children.length === 1 &&
    children[0].localName === 'mstyle' &&
    signature(children[0]) === signature(element)
  ) {
    return style(children[0], context);
  }
  let inner = context;
  const switches: string[] = [];
  const switchTo = (key: string) => {
    const name = tables().sizes[key];
    if (name === undefined) {
      context.lost.add('size');
      return;
    }
    const written = pick(name, context);
    switches.push(written);
    inner = { ...inner, emScale: styleEmScale(written, inner) };
  };
  const displaystyle = attributes.get('displaystyle');
  if (attributes.has('scriptlevel') || displaystyle !== undefined) {
    inner = {
      ...inner,
      displayStyle:
        displaystyle === undefined
          ? inner.displayStyle
          : displaystyle === 'true',
    };
    switchTo(
      signatureOf(
        'mstyle',
        new Map(
          [...attributes].filter(
            ([name]) => name === 'displaystyle' || name === 'scriptlevel'
          )
        )
      )
    );
  }
  const mathsize = attributes.get('mathsize');
  if (mathsize !== undefined) {
    switchTo(signatureOf('mstyle', new Map([['mathsize', mathsize]])));
  }
  if (attributes.has('mathbackground')) context.lost.add('color');
  let body = row(children, inner);
  if (switches.length > 0) body = group(join([...switches, body.tex]));
  const mathcolor = attributes.get('mathcolor');
  return mathcolor === undefined ? body : color(mathcolor, body, context);
};

const padded = (element: MathmlElementLike, context: Context): Tex => {
  const named = wrapped(element, tables().padding, context);
  if (named !== undefined) return named;
  const [space] = Array.from(element.children);
  if (
    element.children.length === 1 &&
    signature(element) === 'mpadded height="0em" voffset="0em"' &&
    space.localName === 'mspace' &&
    isLeaf(space)
  ) {
    const attributes = attributesOf(space);
    const width = emWidth(attributes.get('width'));
    const height = emWidth(attributes.get('height'));
    if (
      attributes.size === 3 &&
      attributes.get('mathbackground') === 'black' &&
      width !== undefined &&
      height !== undefined
    ) {
      return unit(
        `\\rule{${roundTripEm(width, context)}}{${roundTripEm(height, context)}}`
      );
    }
  }
  const attributes = readOrRefuse(element, [
    'depth',
    'height',
    'lspace',
    'mathbackground',
    'style',
    'voffset',
    'width',
  ]);
  const border = attributes.get('style');
  if (border !== undefined && !/^border: [\d.]+em solid [^;]+$/u.test(border)) {
    refuse(element);
  }
  if (attributes.has('mathbackground') || border !== undefined) {
    context.lost.add('color');
  }
  context.lost.add('spacing');
  return row(childrenOf(element), context);
};

const accentOf = (element: MathmlElementLike, mark: MathmlElementLike) => {
  if (!isLeaf(mark)) return undefined;
  const key = `${signature(element)}>${signature(mark)}`;
  return (
    tables().accents.math[key]?.[textOf(mark)] ??
    tables().accents.text[key]?.[textOf(mark)]
  );
};

/** A brace such as `\overbrace`, whose scripts KaTeX sets over its mark. */
const isBrace = (element: MathmlElementLike) =>
  (element.localName === 'mover' || element.localName === 'munder') &&
  element.getAttribute('accent') === null &&
  element.getAttribute('accentunder') === null &&
  element.children.length === 2 &&
  accentOf(element, element.children[1]) !== undefined;

const scripts = (
  context: Context,
  sub: MathmlElementLike | undefined,
  sup: MathmlElementLike | undefined
) => {
  const inner = scriptContext(context);
  const script = (prefix: string, part: MathmlElementLike | undefined) =>
    part === undefined ? '' : prefix + scriptArgument(row([part], inner));
  return `${script('_', sub)}${script('^', sup)}`;
};

const scripted: MathmlRule = (element, context) => {
  const tag = element.localName;
  const side = tag.startsWith('ms');
  const [first, second, third] = exactly(
    element,
    tag === 'msubsup' || tag === 'munderover' ? 3 : 2
  );
  const upper = tag === 'msup' || tag === 'mover';
  const under = upper ? undefined : second;
  const over = upper ? second : third;
  readOrRefuse(
    element,
    side
      ? ['subscriptshift', 'superscriptshift']
      : ['accent', 'accentunder', 'align']
  );
  if (!side) {
    const mark = over ?? under;
    if (mark !== undefined && (over === undefined || under === undefined)) {
      const accent = accentOf(element, mark);
      if (accent !== undefined) {
        return unit(`${pick(accent, context)}{${row([first], context).tex}}`);
      }
    }
    if (isLeaf(first) && first.localName === 'mo') {
      const arrow = tables().arrows[signature(first)]?.[textOf(first)];
      const labels = [under, over].filter((label) => label !== undefined);
      if (
        arrow !== undefined &&
        labels.every(
          (label) => signature(label) === MATHML_TEX_ARROW_LABEL_SIGNATURE
        )
      ) {
        const label = (part: MathmlElementLike | undefined) =>
          part === undefined ? '' : row(childrenOf(part), context).tex;
        const below = under === undefined ? '' : optional(label(under));
        return unit(`${pick(arrow, context)}${below}{${label(over)}}`);
      }
    }
  }
  const operator = operatorOf(first, context);
  if (side || operator || isBrace(first)) {
    let head: string;
    if (!operator) head = base(row([first], context));
    else if (side) {
      head =
        operator.tex +
        (context.displayStyle && operator.displayLimits ? '\\nolimits' : '');
    } else if (
      !context.displayStyle &&
      first.getAttribute('movablelimits') === 'true'
    ) {
      head = operator.tex;
    } else {
      // Starred operator names place limits above and below only in display style.
      const placed =
        context.displayStyle &&
        (operator.displayLimits || operator.limitsTex !== operator.tex);
      head = operator.limitsTex + (placed ? '' : '\\limits');
    }
    return { tex: head + scripts(context, under, over), unit: false };
  }
  const inner = scriptContext(context);
  let { tex } = row([first], context);
  if (under !== undefined) {
    tex = `\\underset{${row([under], inner).tex}}{${tex}}`;
  }
  if (over !== undefined) tex = `\\overset{${row([over], inner).tex}}{${tex}}`;
  return unit(tex);
};

const multiscripts = (element: MathmlElementLike, context: Context): Tex => {
  readOrRefuse(element, ['subscriptshift', 'superscriptshift']);
  const [first, ...rest] = childrenOf(element);
  if (first === undefined) refuse(element);
  const split = rest.findIndex((child) => child.localName === 'mprescripts');
  const post = split === -1 ? rest : rest.slice(0, split);
  const pre = split === -1 ? [] : rest.slice(split + 1);
  if (post.length % 2 === 1 || pre.length % 2 === 1) refuse(element);
  const pairs = (list: MathmlElementLike[]) => {
    const parts: string[] = [];
    for (let index = 0; index < list.length; index += 2) {
      const [sub, sup] = [list[index], list[index + 1]].map((script) =>
        script.localName === 'none' ? undefined : script
      );
      parts.push(scripts(context, sub, sup));
    }
    return parts;
  };
  const before = pairs(pre).map((script) => `{}${script}`);
  const [attached, ...after] = pairs(post);
  return {
    tex: join([
      ...before,
      base(row([first], context)) + (attached ?? ''),
      ...after.map((script) => `{}${script}`),
    ]),
    unit: false,
  };
};

const fencedElement = (element: MathmlElementLike, context: Context): Tex => {
  const attributes = readOrRefuse(element, ['close', 'open', 'separators']);
  const children = childrenOf(element);
  const separators = Array.from(
    (attributes.get('separators') ?? ',').replaceAll(/\s/gu, '')
  );
  const parts = ['\\left', delimiter(attributes.get('open') ?? '(', context)];
  children.forEach((child, index) => {
    if (index > 0 && separators.length > 0) {
      const ch = separators[Math.min(index - 1, separators.length - 1)];
      parts.push(character(element, 'mo', ch, context));
    }
    parts.push(row([child], context).tex);
  });
  parts.push(
    '\\right',
    delimiter(attributes.get('close') ?? ')', context, true)
  );
  return unit(join(parts));
};

const action = (element: MathmlElementLike, context: Context): Tex => {
  const attributes = readOrRefuse(element, ['actiontype', 'selection']);
  const selection = attributes.get('selection');
  if (selection !== undefined && selection !== '1') refuse(element);
  const [first, ...rest] = childrenOf(element);
  if (first === undefined) refuse(element);
  for (const child of rest) context.lost.add(`maction <${child.localName}>`);
  return row([first], context);
};

const semantics = (element: MathmlElementLike, context: Context): Tex => {
  const children = childrenOf(element);
  const [first] = children;
  if (
    first !== undefined &&
    isMathmlName(first.localName) &&
    first.localName !== 'annotation' &&
    first.localName !== 'annotation-xml'
  ) {
    return row([first], context);
  }
  const presentation = children.find(
    (child) =>
      child.localName === 'annotation-xml' &&
      PRESENTATION_ENCODING.test(child.getAttribute('encoding') ?? '')
  );
  return presentation === undefined
    ? refuse(element)
    : row(childrenOf(presentation), context);
};

const isAttributelessMoHoldingOneElement = (element: MathmlElementLike) =>
  element.localName === 'mo' &&
  attributesOf(element).size === 0 &&
  element.children.length === 1;

const token: MathmlRule = (element, context) => {
  if (!isLeaf(element)) {
    if (element.localName === 'mtext') refuse(element);
    const children = childrenOf(element);
    if (isAttributelessMoHoldingOneElement(element)) {
      return unit(`\\mathop{${row(children, context).tex}}`);
    }
    const named = wrapped(element, tables().classes, context);
    if (named !== undefined) return named;
    if (element.localName === 'mi' && attributesOf(element).size === 0) {
      return unit(`\\mathord{${row(children, context).tex}}`);
    }
    return refuse(element);
  }
  if (element.localName === 'mtext') return mtext(element, context);
  const attributes = tokenAttributes(element);
  const tex = leaf(element, element.localName, attributes, context);
  // MathML Core draws the letters of an `mn` upright.
  return element.localName === 'mn' &&
    !attributes.has('mathvariant') &&
    /[A-Za-z]/u.test(textOf(element))
    ? unit(`\\mathrm{${tex.tex}}`)
    : tex;
};

const RULES = {
  annotation: refuse,
  'annotation-xml': refuse,
  maction: action,
  math: refuse,
  menclose: (element, context) => {
    const named = wrapped(element, tables().enclosures, context);
    if (named !== undefined) return named;
    readOrRefuse(element, ['notation']);
    context.lost.add('enclosure');
    return row(childrenOf(element), context);
  },
  merror: refuse,
  mfenced: fencedElement,
  mfrac: (element, context) => {
    const attributes = readOrRefuse(element, ['bevelled', 'linethickness']);
    const [numerator, denominator] = exactly(element, 2).map((part) =>
      row([part], scriptContext(context))
    );
    if (attributes.has('bevelled')) context.lost.add('size');
    const thickness = attributes.get('linethickness');
    if (thickness === undefined) {
      return unit(join(['\\frac', argument(numerator), argument(denominator)]));
    }
    const width = emWidth(thickness);
    if (/^0(?:\.0*)?(?:px|em|pt)?$/u.test(thickness)) {
      return group(`${base(numerator)} \\atop ${base(denominator)}`);
    }
    if (width !== undefined) {
      return group(
        `${base(numerator)} \\above{${roundTripEm(width, context)}} ${base(denominator)}`
      );
    }
    context.lost.add('size');
    return unit(join(['\\frac', argument(numerator), argument(denominator)]));
  },
  mglyph: refuse,
  mi: token,
  mlabeledtr: refuse,
  mlongdiv: refuse,
  mmultiscripts: multiscripts,
  mn: token,
  mo: token,
  mover: scripted,
  mpadded: padded,
  mphantom: (element, context) => {
    const named = wrapped(element, tables().padding, context);
    return named ?? refuse(element);
  },
  mprescripts: refuse,
  mroot: (element, context) => {
    readOrRefuse(element, []);
    const [radicand, index] = exactly(element, 2);
    const degree = row([index], scriptContext(context));
    return unit(
      `\\sqrt${optional(degree.tex)}{${row([radicand], context).tex}}`
    );
  },
  mrow: (element, context) => {
    readOrRefuse(element, []);
    const children = childrenOf(element);
    return fenced(children, context) ?? group(row(children, context).tex);
  },
  ms: (element, context) => {
    const attributes = readOrRefuse(element, ['lquote', 'rquote']);
    const quoted = `${attributes.get('lquote') ?? '"'}${textOf(element)}${attributes.get('rquote') ?? '"'}`;
    return unit(`\\text{${textRun(element, quoted, context)}}`);
  },
  mscarries: refuse,
  mscarry: refuse,
  msgroup: refuse,
  msline: refuse,
  mspace,
  msqrt: (element, context) => {
    readOrRefuse(element, []);
    return unit(`\\sqrt{${row(childrenOf(element), context).tex}}`);
  },
  msrow: refuse,
  mstack: refuse,
  mstyle: style,
  msub: scripted,
  msubsup: scripted,
  msup: scripted,
  mtable: (table, context) =>
    environmentOf(table, '', '', context) ??
    tagged(table, context) ??
    matrix(table, context),
  mtd: refuse,
  mtext: token,
  mtr: refuse,
  munder: scripted,
  munderover: scripted,
  none: (element) => {
    exactly(element, 0);
    return unit('{}');
  },
  semantics,
} satisfies Record<string, MathmlRule>;

/** Local name of a MathML element the TeX converter handles. */
export type MathmlElementName = keyof typeof RULES;

/** Check whether the TeX converter recognizes a MathML element's local name. */
export const MATHML_ELEMENTS: ReadonlySet<string> = new Set(Object.keys(RULES));

const isMathmlName = (name: string): name is MathmlElementName =>
  Object.hasOwn(RULES, name);

const convert = (element: MathmlElementLike, context: Context): Tex =>
  isMathmlName(element.localName)
    ? RULES[element.localName](element, context)
    : refuse(element);

/** Rebuilds a LaTeX string and loss report from a DOM-free MathML element tree. */
export const rebuildTexFromMathml = (
  math: MathmlElementLike,
  display: 'block' | 'inline'
): MathmlTex => {
  const context: Context = {
    block: display === 'block',
    displayStyle: display === 'block',
    lost: new Set(),
    picks: new Map(),
    emScale: 1,
  };
  try {
    const body = row(childrenOf(math), context);
    const tex = body.unbraced ?? body.tex;
    if (tex.trim() === '') refuse(math);
    const picks = [...context.picks.values()];
    return context.lost.size > 0
      ? { kind: 'approximate', lost: [...context.lost], picks, tex }
      : { kind: 'exact', picks, tex };
  } catch (error) {
    if (error instanceof RefusalError) {
      return { element: error.element, kind: 'refused' };
    }
    throw error;
  }
};
