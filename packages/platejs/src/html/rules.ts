import {
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON as Descendant,
  type TextNode,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import { words } from '../core/render-values';
import { isSafeObjectKey, sameValue } from '../interchange/json-helpers';
import { Builder } from './engine/builder';
import { num } from './engine/list';
import { createWalker, tagOf } from './engine/read';
import {
  createListReader,
  hasClass,
  integerOf,
  isListTag,
  type ListHost,
  listInside,
  type ListPlace,
  onlyChildOf,
  OWN,
  type Own,
  positiveOf,
  readHtmlTable,
  type ReadScope,
  takeCheckbox,
} from './lists-tables';
import { decideSafeUrl } from './policy';
import {
  createHtmlPropReaders,
  type HtmlLoss,
  without,
  withoutColumns,
} from './props';
import {
  type HtmlCodec,
  type HtmlCodecs,
  resolveLinkSchemes,
} from './registry';
import {
  BLOCK_TAGS,
  canvasWhite,
  childOf,
  codeTextOf,
  elementView,
  HEADING,
  isCodeElement,
  isInlineTag,
  PLAIN_TAGS,
} from './style';

export type { HtmlLoss } from './props';
export type HtmlContent = Readonly<{
  hasLost: boolean;
  inlineOnly: boolean;
  nodes: readonly Descendant[];
  roots: Readonly<Record<string, readonly Descendant[]>>;
}>;
interface RuleScope extends ReadScope {
  readonly list?: ListPlace;
  readonly side?: Own;
}
type Rule = (element: Element, tag: string, scope: RuleScope) => void;

const COMMON_KEYS = words(
  'align backgroundColor blockquote bold bookmark code codeBlock color column columnGroup details fontFamily fontSize heading horizontalRule image indent italic kbd lineHeight link list pageFlow paragraph paragraphBorder paragraphShading script strikethrough summary table tableCell tableRow textAlign underline'
);
const MONOSPACE = /^['"]?(?:consolas|courier\s+new|monospace)\b/i;
const TARGET = /^_(?:blank|parent|self|top)$/;

const paragraph = (): ElementNode => ({ children: [], type: 'paragraph' });
const textMarksEqual = (a: TextNode, b: TextNode): boolean => {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => sameValue(a[k], b[k]));
};
const filled = (nodes: Descendant[]): Descendant[] =>
  nodes.length ? nodes : [{ text: '' }];
const addToLine = (kids: Descendant[], kid: Descendant): void => {
  const last = kids.at(-1);
  if (
    last &&
    isTextNode(last) &&
    isTextNode(kid) &&
    textMarksEqual(last, kid)
  ) {
    kids[kids.length - 1] = { ...last, text: last.text + kid.text };
  } else kids.push(kid);
};
const isHidden = (el: Element, tag: string) =>
  el.hasAttributes() &&
  (el.hasAttribute('data-editor-prevent-deserialization') ||
    el.hasAttribute('data-editor-spacer') ||
    (tag === 'input' && el.getAttribute('type')?.toLowerCase() === 'checkbox'));
const sideOf = ({ indent, indentEnd, indentStart }: Own): Own | undefined =>
  indent || indentEnd || indentStart
    ? {
        ...(indent !== undefined && { indent }),
        ...(indentEnd !== undefined && { indentEnd }),
        ...(indentStart !== undefined && { indentStart }),
      }
    : undefined;
const isStray = (el: Element): boolean => {
  if (el.firstChild) return false;
  const isOpener = (g: Element | null) =>
    g !== null &&
    tagOf(g) === 'p' &&
    !g.firstChild &&
    (g.hasAttribute('data-editor-node') || g.hasAttribute('data-indent'));
  const next = el.nextElementSibling;
  if (isOpener(el)) {
    return (
      next !== null &&
      isListTag(tagOf(next)) &&
      next.hasAttribute(`${OWN}list-id`)
    );
  }
  if (el.hasAttributes()) return false;
  let [before, last]: [Element | null, Element | null] = [
    el.previousElementSibling,
    null,
  ];
  while (before && isListTag(tagOf(before))) {
    last = before;
    before = before.previousElementSibling;
  }
  return last?.hasAttribute(`${OWN}list-id`) === true && isOpener(before);
};
const langOf = (el: Element) =>
  el.getAttribute(`${OWN}language`) ||
  el.getAttribute('data-lang') ||
  /(?:^|\s)language-(\S+)/.exec(el.getAttribute('class') ?? '')?.[1] ||
  undefined;
const codePropsOf = (el: Element): Own => {
  const code = el.querySelector('code');
  const language = langOf(el) ?? (code && langOf(code));
  const meta = el.getAttribute(`${OWN}code-meta`);
  return { ...(language && { language }), ...(meta && { meta }) };
};
const codeOf = (el: Element): string => {
  const text = codeTextOf(el);
  const wanted =
    integerOf(el.getAttribute(`${OWN}code-trailing-newlines`)) ?? 0;
  return (
    text +
    '\n'.repeat(Math.max(0, wanted - (/\n*$/.exec(text)?.[0].length ?? 0)))
  );
};
/** Reads a sanitized HTML root element into Plate blocks and named roots. */
export const readHtmlContent = (
  root: Element,
  {
    codecs,
    editor,
    isClipboard,
    isSlice,
    keepsSpaces,
    report,
    source,
  }: Readonly<{
    codecs: HtmlCodecs | null;
    editor?: Editor;
    isClipboard: boolean;
    isSlice: boolean;
    keepsSpaces: boolean;
    report: (loss: HtmlLoss) => void;
    source: string;
  }>
): HtmlContent => {
  const known = codecs?.reads ? codecs.known : COMMON_KEYS;
  const hasList = known.has('list');
  const isGoogleDocs = /docs-internal-guid/i.test(source);
  const hasAppleSpace = isSlice && source.includes('Apple-converted-space');
  const hasAppleNewline = source.includes('Apple-interchange-newline');
  const roots: Record<string, Descendant[]> = {};
  let hasLost = false;
  let hasBlocksFn: (el: Element) => boolean = () => false;

  const {
    codecsOf,
    cssOf,
    entered,
    indentOf,
    indentTypes,
    listTypes,
    propsOf,
    reportUnknown,
    stateOf,
    styled,
  } = createHtmlPropReaders({
    codecs,
    editor,
    hasBlocks: () => hasBlocksFn,
    isClipboard,
    isGoogleDocs,
    known,
    report,
    source,
  });
  const schemes = resolveLinkSchemes(codecs, stateOf);

  const out = new Builder({ isSlice, readsNbsp: isClipboard || isSlice });
  const { hasBlocks, walk } = createWalker<RuleScope>(out, {
    element: (el, tag, scope) => readElement(el, tag, scope),
    kindOf: (el, tag) => {
      if (isHidden(el, tag)) return 'void';
      const isInl = isInlineTag(tag);
      const [codec] = codecsOf(el, tag, 'element');
      return codec
        ? codec.isInline
          ? codec.isVoid
            ? 'void'
            : 'inline'
          : isInl
            ? 'cut'
            : 'block'
        : isInl
          ? 'inline'
          : 'block';
    },
  });
  hasBlocksFn = hasBlocks;

  const { joinLists, listPropsOf, newId, noteStart } = createListReader(
    { cssOf, indentOf },
    codecs?.readMarker
  );
  const plain = (s: RuleScope): RuleScope => ({
    ...s,
    isCode: false,
    isRaw: s.isPre,
    marks: {},
    weight: 400,
  });
  const apart = (s: RuleScope): RuleScope => ({
    ...s,
    depth: 1,
    list: undefined,
    listId: undefined,
    side: undefined,
  });
  const base: RuleScope = apart({
    depth: 1,
    heading: 0,
    isCode: false,
    isPre: keepsSpaces,
    isRaw: keepsSpaces,
    isRtl: root.closest('[dir]')?.getAttribute('dir')?.toLowerCase() === 'rtl',
    isShaded: false,
    marks: {},
    weight: 400,
  });
  const fresh = (el: Element, { isPre, isRtl }: RuleScope): RuleScope =>
    entered(el, { ...base, isPre, isRaw: isPre, isRtl });
  const lose = (message: string, el: Element, tag: string) => {
    if (!codecsOf(el, tag, 'element').some((c) => c.decodeOnly)) {
      hasLost = true;
      report({ kind: 'element', message, owner: 'core:html', tag });
    }
  };
  const readCode = (el: Element): Descendant[] => {
    for (const inner of Array.from(el.querySelectorAll('*'))) {
      const tag = tagOf(inner);
      reportUnknown(inner, tag);
      if (/^(?:audio|iframe|img|video)$/.test(tag)) {
        lose(`Code cannot hold <${tag}>.`, inner, tag);
      }
    }
    return [{ text: codeOf(el) }];
  };
  const blocksOf = (body: () => void, isApart = false) =>
    joinLists(out.collect(body, isApart));
  const lineOf = (el: Element, scope: RuleScope) => {
    const [blocks, kids]: [Descendant[], Descendant[]] = [[], []];
    let hasLine = false;
    const read = () => walk(el, scope);
    for (const b of blocksOf(
      !hasBlocks(el) ? () => out.open(paragraph(), read) : read,
      true
    )) {
      if (
        !isElementNode(b) ||
        !(
          b.type === 'codeBlock' ||
          b.type === 'heading' ||
          b.type === 'paragraph' ||
          HEADING.test(b.type)
        )
      ) {
        blocks.push(b);
        continue;
      }
      if (hasLine) addToLine(kids, { text: '\n' });
      for (const kid of b.children) addToLine(kids, kid);
      hasLine = true;
    }
    return { blocks, kids };
  };
  const transparent: Rule = (el, _tag, scope) => {
    out.boundary();
    walk(el, scope);
    out.boundary();
  };
  const drop: Rule = (el, tag, scope) => {
    hasLost = true;
    if (tag === 'img') {
      const alt = el.getAttribute('alt');
      if (alt) out.text(alt, scope.marks);
    } else if (tag === 'iframe') {
      if (!el.getAttribute('src')) walk(el, scope);
    } else if (tag === 'figure') {
      const cap = el.querySelector('figcaption');
      if (cap) out.box(paragraph, () => walk(cap, fresh(cap, scope)));
    }
  };

  const claim = (
    codec: HtmlCodec,
    el: Element,
    tag: string,
    scope: RuleScope
  ): boolean => {
    const claimed = new Set<unknown>();
    const view = elementView(el);
    const pluginState = stateOf(codec.pluginKey) ?? codec.pluginState;
    const given = codec.decode
      ? codec.decode({
          decodeInline: (c: Element) => {
            const { blocks, kids } = lineOf(c, fresh(c, scope));
            return [...kids, ...blocks];
          },
          element: view,
          html: source,
          pluginState,
          preserve: (...names: unknown[]) => {
            for (const n of names) claimed.add(n);
          },
          report: ({
            action,
            kind,
            message,
          }: Pick<HtmlLoss, 'action' | 'kind' | 'message'>) =>
            report({ action, kind, message, owner: codec.key }),
          tag,
        })
      : codec.deserialize?.(view, { html: source, tag });
    if (given === null) {
      drop(el, tag, scope);
      return true;
    }
    if (!isObj(given)) return false;
    if (!codec.continuation) {
      for (const name of el.getAttributeNames()) {
        if (
          name.startsWith(OWN) &&
          !claimed.has(name) &&
          !(
            known.has('indent') &&
            /^data-editor-html-indent(?:-start)?$/.test(name)
          )
        ) {
          report({
            attribute: name,
            kind: 'attribute',
            message: `Dropped "${name}".`,
            owner: codec.key,
            tag,
          });
        }
      }
    }
    const { children, contentRoots, ...props } = given;
    if (isObj(contentRoots)) {
      const childRoots: Record<string, string> = {};
      for (const [slot, content] of Object.entries(contentRoots)) {
        if (!isSafeObjectKey(slot) || !isObj(content)) continue;
        const place = (content as unknown as Element).closest('*');
        if (!place) continue;
        const name = newId('root');
        childRoots[slot] = name;
        roots[name] = blocksOf(() => walk(place, fresh(place, scope)), true);
        if (place === el) place.replaceChildren();
        else place.remove();
      }
      props.childRoots = childRoots;
    }
    const kids = Array.isArray(children)
      ? filled(children as Descendant[])
      : null;
    if (codec.createsElement) {
      const own = { ...propsOf(el, tag, scope), ...props };
      const type = (isString(props.type) && props.type) || 'paragraph';
      if (kids) {
        out.add({ ...own, children: kids, type });
        return true;
      }
      const blocks = blocksOf(() => walk(el, scope));
      const [first] = blocks;
      const takes =
        isElementNode(first) &&
        first.type === 'paragraph' &&
        Object.keys(first).every(
          (k) => k === 'type' || k === 'children' || !(k in props)
        );
      out.add(
        (takes
          ? { ...own, ...first }
          : { ...own, children: [{ text: '' }], type }) as ElementNode
      );
      for (const block of takes ? blocks.slice(1) : blocks) {
        if (!isElementNode(block)) continue;
        const contClaimed = new Set<string>();
        const cont = codec.continuation?.({
          block,
          element: elementView(el),
          html: source,
          pluginState,
          preserve: (...ns: string[]) => {
            for (const n of ns) contClaimed.add(n);
          },
          tag,
        });
        if (!isObj(cont)) out.add(block);
        else if (indentTypes.has(block.type)) {
          out.add({ ...block, ...(cont as Own) });
        } else {
          for (const n of contClaimed) {
            if (el.hasAttribute(n)) {
              report({
                attribute: n,
                kind: 'attribute',
                message: `Dropped "${n}".`,
                owner: codec.key,
                tag,
              });
            }
          }
          out.add(block);
        }
      }
      return true;
    }
    const type = (isString(props.type) && props.type) || codec.key;
    if (codec.isInline) {
      if (kids || codec.isVoid) {
        out.inline(
          {
            ...props,
            children: codec.isMarkableVoid
              ? [{ ...scope.marks, text: '' }]
              : (kids ?? [{ text: '' }]),
            type,
          },
          !isInlineTag(tag)
        );
      } else out.wrap({ ...props, children: [], type }, () => walk(el, scope));
      return true;
    }
    const own = out.isInText
      ? indentTypes.has(type) && { ...scope.side, ...indentOf(el, scope) }
      : propsOf(el, tag, scope);
    const block = { ...own, ...props, children: [], type };
    if (kids || codec.isVoid) {
      out.add({ ...block, children: kids ?? [{ text: '' }] }, isInlineTag(tag));
    } else if (codec.isBlockOnly || hasBlocks(el)) {
      out.add({ ...block, children: filled(blocksOf(() => walk(el, scope))) });
    } else out.open(block, () => walk(el, plain(scope)));
    return true;
  };

  const placeOf =
    (
      { level, own, props }: Readonly<{ level: number; own: Own; props: Own }>,
      list?: ListPlace
    ) =>
    (given: ElementNode, isHead: boolean): ElementNode => {
      let block = given;
      if (!isHead) {
        if (!indentTypes.has(block.type)) {
          for (const k of Object.keys(own)) {
            report({
              attribute: k,
              kind: 'attribute',
              message: `Omitted "${k}" on "${block.type}".`,
              owner: 'list',
              tag: 'li',
            });
          }
          return block;
        }
        if (Number.isSafeInteger(level + 1)) {
          return {
            ...own,
            ...block,
            indent: Math.max(level + 1, num(block.indent)),
          };
        }
        report({
          attribute: 'indent',
          kind: 'attribute',
          message: 'Indent overflow.',
          owner: 'list',
          tag: 'li',
        });
        return block;
      }
      if (list?.host && block.type === 'paragraph') {
        block = { ...list.host.props, ...block, type: list.host.type };
      }
      if (
        block.listId ||
        (list && block.type === 'details' && hasClass(list.element, 'toggle'))
      ) {
        return block;
      }
      if (!listTypes.has(block.type)) {
        if (
          !(block.type === 'heading' || HEADING.test(block.type)) ||
          !listTypes.has('paragraph')
        ) {
          report({
            action: 'unwrapped',
            kind: 'element',
            message: `List cannot hold "${block.type}".`,
            owner: 'list',
            tag: 'li',
          });
          return block;
        }
        report({
          action: 'replaced',
          kind: 'element',
          message: 'Heading replaced in list.',
          owner: 'list',
          tag: `h${num(block.level, 1)}`,
        });
        block = { children: block.children, type: 'paragraph' };
      }
      const next = {
        ...own,
        ...block,
        ...(indentTypes.has(block.type) ? props : without(props, 'indent')),
      };
      if (list) noteStart(next, list);
      return next;
    };

  const readList = (
    el: Element,
    tag: string,
    scope: RuleScope,
    host?: ListHost
  ): void => {
    const inner = isGoogleDocs ? { ...scope, marks: {} } : scope;
    if (!hasList) {
      transparent(el, tag, inner);
      return;
    }
    const hasItems = childOf(el, 'li') !== undefined;
    const id = scope.listId ?? newId('list');
    const list: ListPlace = {
      depth: scope.depth,
      element: el,
      host,
      id,
      isFirst: true,
      isNew: scope.listId === undefined,
      tag,
    };
    const next: RuleScope = {
      ...inner,
      depth: hasItems ? scope.depth + 1 : scope.depth,
      list,
      listId: id,
    };
    if (hasItems) {
      out.boundary();
      walk(el, next);
      out.boundary();
      return;
    }
    const [first, ...rest] = blocksOf(() => walk(el, next));
    if (!isElementNode(first)) return;
    out.add(
      placeOf(
        {
          level: scope.depth,
          own: {},
          props: listPropsOf(el, scope, list) ?? {},
        },
        list
      )(first, true)
    );
    for (const block of rest) if (isElementNode(block)) out.add(block);
  };

  const addCode = (el: Element, list: Own | null) => {
    out.add({
      ...(indentTypes.has('codeBlock') && list),
      ...codePropsOf(el),
      children: readCode(el),
      type: 'codeBlock',
    });
  };

  const readBox: Rule = (el, tag, scope) => {
    if (tag === 'div' && known.has('columnGroup')) {
      const isGroup = el.hasAttribute(`${OWN}column-group`);
      if (isGroup || el.hasAttribute(`${OWN}column`)) {
        const own = propsOf(el, tag, scope);
        const blocks = blocksOf(() => walk(el, scope));
        if (isGroup) {
          out.add({ ...own, children: filled(blocks), type: 'columnGroup' });
          return;
        }
        const given = el.getAttribute(`${OWN}column-width`);
        const width = positiveOf(given);
        if (given !== null && !width) {
          report({
            kind: 'attribute',
            message: 'HTML column width is not a positive finite number.',
            owner: 'column',
          });
        }
        out.add({
          ...own,
          ...(width && width !== 1 && { width }),
          children: filled(withoutColumns(blocks)),
          type: 'column',
        });
        return;
      }
    }
    reportUnknown(el, tag);
    const inner = styled(el, tag, scope, false);
    if (el.getAttribute('data-editor') === 'true' || hasBlocks(el)) {
      out.box(paragraph, () => walk(el, inner));
      return;
    }
    const list = hasList ? listPropsOf(el, scope) : null;
    const own = {
      ...propsOf(el, tag, scope, list?.indent === undefined),
      ...list,
    };
    out.box(
      () => ({ ...own, ...paragraph() }),
      () => walk(el, inner),
      Object.keys(own).length > 0
    );
  };

  const readHeading: Rule = (el, tag, scope) => {
    const level = Number(tag[1]);
    const isKnown = known.has('heading') || known.has(tag);
    const hasLevel = codecs?.hasHeadingType ?? known.has('heading');
    const type = isKnown ? (hasLevel ? 'heading' : tag) : 'paragraph';
    const list = hasList ? listPropsOf(el, scope) : null;
    const own = {
      ...propsOf(el, tag, scope, list?.indent === undefined),
      ...(isKnown && hasLevel && { level }),
    };
    const inside = hasList ? listInside(el) : null;
    if (inside) {
      readList(inside, tagOf(inside), scope, {
        isCode: false,
        props: own,
        type,
      });
      return;
    }
    out.open(
      { ...own, ...(indentTypes.has(type) && list), children: [], type },
      () =>
        walk(el, {
          ...scope,
          heading: isKnown ? level : -1,
          isCode: false,
          isRaw: scope.isPre,
          side: sideOf(own),
          weight: 700,
        }),
      () => ({ ...own, children: [], type })
    );
  };

  const rules = new Map<string, Rule>([
    [
      'a',
      (el, tag, scope) => {
        const href = el.getAttribute('href')?.trim();
        const safe = href ? decideSafeUrl('navigation', href) : null;
        if (safe?.ok) {
          const scheme = /^([a-z][a-z\d+.-]*):/i
            .exec(safe.url)?.[1]
            .toLowerCase();
          if (scheme && schemes && !schemes.includes(scheme)) {
            report({
              action: 'unwrapped',
              kind: 'attribute',
              message: `Disallowed scheme "${scheme}".`,
              owner: 'link',
              tag,
            });
          } else if (known.has('link')) {
            const target = el.getAttribute('target') ?? '';
            out.wrap(
              {
                ...(TARGET.test(target) && { target }),
                children: [],
                type: 'link',
                url: safe.url,
              },
              () => walk(el, scope)
            );
            return;
          }
        }
        walk(el, scope);
      },
    ],
    ['audio', (el, tag) => lose(`No mapping for <${tag}>.`, el, tag)],
    ['video', (el, tag) => lose(`No mapping for <${tag}>.`, el, tag)],
    [
      'iframe',
      (el, tag, scope) => {
        if (codecs?.admitsIframe) walk(el, scope);
        else lose('Removed unsafe HTML element <iframe>.', el, tag);
      },
    ],
    [
      'canvas',
      (el, tag, scope) => {
        report({
          action: 'unwrapped',
          kind: 'element',
          message: 'Unwrapped <canvas>.',
          owner: 'core:html',
          tag,
        });
        walk(el, scope);
      },
    ],
    [
      'img',
      (el, tag, scope) => {
        const type =
          codecs?.imageType ?? (known.has('image') ? 'image' : undefined);
        if (!type) {
          lose('No mapping for <img>.', el, tag);
          return;
        }
        const address = el.getAttribute('src')?.trim();
        const safe = address ? decideSafeUrl('image', address) : null;
        const alt = el.getAttribute('alt');
        if (safe?.ok) {
          out.add(
            {
              ...(indentTypes.has(type) && scope.side),
              ...(alt && { alt }),
              children: [{ text: '' }],
              type,
              url: safe.url,
            },
            true
          );
        } else if (alt) out.text(alt, scope.marks);
      },
    ],
    [
      'blockquote',
      (el, tag, scope) => {
        const list = hasList ? listPropsOf(el, scope) : null;
        const blocks = blocksOf(() => walk(el, apart(scope)));
        out.add({
          ...propsOf(el, tag, scope, list?.indent === undefined),
          ...(indentTypes.has('blockquote') && list),
          children: blocks.length
            ? blocks
            : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'blockquote',
        });
      },
    ],
    [
      'details',
      (el, tag, scope) => {
        if (!known.has('details')) {
          readBox(el, tag, scope);
          return;
        }
        const summary = childOf(el, 'summary');
        const only = summary && onlyChildOf(summary);
        const heading = only && HEADING.test(tagOf(only)) ? only : undefined;
        const title = heading ?? summary;
        const { blocks, kids } = title
          ? lineOf(
              title,
              fresh(title, summary ? entered(summary, scope) : scope)
            )
          : { blocks: [], kids: [] };
        const level =
          heading && known.has('heading')
            ? Number(tagOf(heading)[1])
            : undefined;
        out.add({
          ...propsOf(el, tag, scope),
          children: [
            {
              ...(level && { level }),
              children: filled(kids),
              type: 'summary',
            },
            ...blocks,
            ...blocksOf(() => walk(el, apart(scope), summary)),
          ],
          type: 'details',
        });
      },
    ],
    [
      'hr',
      (el, tag, scope) => {
        out.add({
          ...propsOf(el, tag, scope),
          children: [{ text: '' }],
          type:
            known.has('horizontalRule') && !known.has('hr')
              ? 'horizontalRule'
              : 'hr',
        });
      },
    ],
    [
      'li',
      (el, tag, scope) => {
        const { list } = scope;
        const props = hasList
          ? listPropsOf(el, scope, list, list && takeCheckbox(el, list.tag))
          : null;
        const own = propsOf(el, tag, scope, props?.indent === undefined);
        const level = num(props?.indent, scope.depth);
        const inner: RuleScope = {
          ...(isGoogleDocs
            ? { ...scope, marks: {} }
            : styled(el, tag, scope, false)),
          isCode: false,
          isRaw: scope.isPre,
          list: undefined,
          side: undefined,
        };
        const host = list?.host;
        if (list) list.isFirst = false;
        if (host?.isCode) {
          out.add({
            ...host.props,
            ...own,
            ...(indentTypes.has(host.type)
              ? props
              : without(props ?? {}, 'indent')),
            children: readCode(el),
            type: host.type,
          });
          return;
        }
        if (!props) {
          if (hasBlocks(el)) {
            out.item(
              (b) => (indentTypes.has(b.type) ? { ...own, ...b } : b),
              () => walk(el, inner)
            );
          } else out.open({ ...own, ...paragraph() }, () => walk(el, inner));
          return;
        }
        out.item(placeOf({ level, own, props }, list), () =>
          walk(el, {
            ...inner,
            depth: level + 1,
            listId: isString(props.listId) ? props.listId : undefined,
          })
        );
      },
    ],
    ['ol', readList],
    ['ul', readList],
    [
      'p',
      (el, tag, scope) => {
        if (hasList && isStray(el)) return;
        const hasAttrs = el.hasAttributes();
        const css = hasAttrs ? cssOf(el) : undefined;
        const list = hasList && hasAttrs ? listPropsOf(el, scope) : null;
        if (hasAttrs && known.has('codeBlock') && isCodeElement(el, css)) {
          addCode(el, list);
          return;
        }
        if (hasAttrs) reportUnknown(el, tag);
        const isCode =
          hasAttrs && MONOSPACE.test(css?.['font-family']?.trim() ?? '');
        const pScope =
          isCode === scope.isCode && (scope.isPre || isCode) === scope.isRaw
            ? scope
            : { ...scope, isCode, isRaw: scope.isPre || isCode };
        const inner = styled(el, tag, pScope, true);
        if (out.isInText) {
          transparent(el, tag, inner);
          return;
        }
        const shade = scope.marks.backgroundColor;
        const hasShade =
          known.has('paragraphShading') &&
          isString(shade) &&
          !(isClipboard && canvasWhite(shade));
        if (!hasAttrs && !hasShade && !codecs?.hasReaders) {
          out.open(paragraph(), () => walk(el, inner), paragraph);
          return;
        }
        const own = {
          ...(hasShade && {
            paragraphShading: shade,
          }),
          ...propsOf(el, tag, scope, list?.indent === undefined),
        };
        const side = sideOf(own);
        const childScope = side ? { ...inner, side } : inner;
        out.open(
          { ...own, ...list, ...paragraph() },
          () => walk(el, childScope),
          () => ({ ...own, ...paragraph() })
        );
      },
    ],
    [
      'pre',
      (el, _tag, scope) => {
        const inside = hasList ? listInside(el) : null;
        if (!inside) addCode(el, hasList ? listPropsOf(el, scope) : null);
        else {
          readList(inside, tagOf(inside), scope, {
            isCode: true,
            props: codePropsOf(el),
            type: 'codeBlock',
          });
        }
      },
    ],
    [
      'table',
      (el, tag, scope) => {
        if (!known.has('table')) {
          transparent(el, tag, scope);
          return;
        }
        const caption = childOf(el, 'caption');
        if (caption) {
          out.box(paragraph, () => walk(caption, entered(caption, scope)));
        }
        const hasCellType = codecs?.hasTableTypes ?? true;
        const cellApart = apart(scope);
        const bareCellScope: RuleScope = {
          ...cellApart,
          isCode: false,
          isRaw: cellApart.isPre,
          marks: without(cellApart.marks as Own, 'backgroundColor'),
        };
        const tableNode = readHtmlTable(el, {
          cellTypeOf: (isH) => (hasCellType ? 'tableCell' : isH ? 'th' : 'td'),
          contentOf: (cell) => {
            if (!cell.hasAttributes() && !codecs?.hasReaders) {
              return blocksOf(() => walk(cell, bareCellScope));
            }
            const inner = entered(cell, cellApart);
            const { marks, ...rest } = styled(
              cell,
              tagOf(cell),
              { ...inner, isCode: false, isRaw: inner.isPre },
              false
            );
            return blocksOf(() =>
              walk(cell, {
                ...rest,
                marks: without(marks as Own, 'backgroundColor'),
              })
            );
          },
          cssOf,
          isClipboard,
          rowType: (codecs?.hasRowType ?? true) ? 'tableRow' : 'tr',
        });
        if (tableNode.children.length > 0) {
          out.add({
            ...propsOf(el, tag, scope, false),
            ...tableNode,
          });
        }
      },
    ],
  ]);

  const inline: Rule = (el, tag, scope) => {
    reportUnknown(el, tag);
    const inner = styled(el, tag, scope);
    const isCode = scope.isCode || tag === 'code';
    walk(
      el,
      isCode === scope.isCode
        ? inner
        : { ...inner, isCode, isRaw: scope.isPre || isCode }
    );
  };

  const readElement: Rule = (el, tag, outer) => {
    if (tag === 'br') {
      if (!hasAppleNewline || !hasClass(el, 'Apple-interchange-newline')) {
        out.br(outer.marks);
      }
      return;
    }
    if (isHidden(el, tag)) return;
    if (
      hasAppleSpace &&
      el.hasAttributes() &&
      hasClass(el, 'Apple-converted-space') &&
      el.textContent === '\u00A0'
    ) {
      out.text(' ', outer.marks, true);
      return;
    }
    const scope = entered(el, outer) as RuleScope;
    if (
      isGoogleDocs &&
      tag === 'b' &&
      el.getAttribute('id')?.startsWith('docs-internal-guid')
    ) {
      walk(el, scope);
      return;
    }
    for (const codec of codecsOf(el, tag, 'element')) {
      if (claim(codec, el, tag, scope)) return;
    }
    (
      rules.get(tag) ??
      (HEADING.test(tag)
        ? readHeading
        : BLOCK_TAGS.has(tag)
          ? readBox
          : PLAIN_TAGS.has(tag)
            ? transparent
            : inline)
    )(el, tag, scope);
  };

  walk(root, base);
  const nodes = joinLists(out.finish());
  return {
    hasLost,
    inlineOnly:
      out.isLoose &&
      nodes.length === 1 &&
      isElementNode(nodes[0]) &&
      nodes[0].type === 'paragraph',
    nodes,
    roots,
  };
};
