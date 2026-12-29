import {
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  textEquals,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import { words } from '../core/render-values';
import { Builder } from './engine/builder';
import { createWalker, tagOf } from './engine/read';
import { canvasWhite } from './html-inline-style';
import {
  BLOCK_TAGS,
  childOf,
  codeTextOf,
  elementView,
  HEADING,
  isCodeElement,
  isInlineTag,
  PLAIN_TAGS,
} from './html-parse.rules.internal';
import { indentTargetTypes, num, resolveIndentOptions } from './list-shared';
import {
  createListReader,
  isListTag,
  type ListHost,
  listInside,
  type ListPlace,
  onlyChildOf,
  takeCheckbox,
} from './lists';
import { decideSafeUrl } from './policy';
import {
  createPropertyReader,
  hasClass,
  type HtmlLoss,
  integerOf,
  type Own,
  OWN,
  positiveOf,
  type ReadScope,
} from './properties';
import {
  createStateReader,
  type HtmlCodec,
  type HtmlCodecs,
  resolveLinkSchemes,
} from './registry';
import { readHtmlTable } from './tables';

interface RuleScope extends ReadScope {
  /** The list that an `li` here belongs to. */
  readonly list?: ListPlace;
  /** The indent of the text around, which a block that cuts this text takes over. */
  readonly side?: Own;
}
type Rule = (element: Element, tag: string, scope: RuleScope) => void;

export type HtmlContent = Readonly<{
  /** Whether content was dropped, so that no content is no empty document. */
  hasLost: boolean;
  /** Whether it is text that stood in no block, as in a copied word. */
  inlineOnly: boolean;
  nodes: readonly Descendant[];
  roots: Readonly<Record<string, readonly Descendant[]>>;
}>;

/** What the reader knows when no plugin says which types there are. */
const COMMON_KEYS = words(
  'align backgroundColor blockquote bold bookmark code codeBlock color column columnGroup details fontFamily fontSize heading horizontalRule image indent italic kbd lineHeight link list pageFlow paragraph paragraphBorder paragraphShading script strikethrough summary table tableCell tableRow textAlign underline'
);
const MONOSPACE = /^['"]?(?:consolas|courier\s+new|monospace)\b/i;
const TARGET = /^_(?:blank|parent|self|top)$/;

const paragraph = (): ElementNode => ({ children: [], type: 'paragraph' });
/** Adds a node to a line. Text goes on in the text in front of it when both have the same marks. */
const addToLine = (kids: Descendant[], kid: Descendant): void => {
  const last = kids.at(-1);
  if (
    last &&
    isTextNode(last) &&
    isTextNode(kid) &&
    textEquals(last, kid, { loose: true })
  ) {
    kids[kids.length - 1] = { ...last, text: last.text + kid.text };
  } else kids.push(kid);
};
const filled = (nodes: Descendant[]): Descendant[] =>
  nodes.length ? nodes : [{ text: '' }];
const isHidden = (element: Element, tag: string): boolean =>
  element.hasAttribute('data-editor-prevent-deserialization') ||
  element.hasAttribute('data-editor-spacer') ||
  (tag === 'input' &&
    element.getAttribute('type')?.toLowerCase() === 'checkbox');
const sideOf = ({ indent, indentEnd, indentStart }: Own): Own | undefined =>
  indent || indentEnd || indentStart
    ? {
        ...(indent !== undefined && { indent }),
        ...(indentEnd !== undefined && { indentEnd }),
        ...(indentStart !== undefined && { indentStart }),
      }
    : undefined;
const without = (own: Own, name: string): Own => {
  const { [name]: _, ...rest } = own;
  return rest;
};

/** Columns do not nest, so a column takes the content of those inside. */
const withoutColumns = (nodes: readonly Descendant[]): Descendant[] =>
  nodes.flatMap((node) => {
    if (!isElementNode(node)) return [node];
    if (node.type === 'columnGroup' || node.type === 'column') {
      return withoutColumns(node.children);
    }
    return [{ ...node, children: withoutColumns(node.children) }];
  });

/** An empty paragraph beside a list, which a parser makes when it finds a list in one. */
const isStray = (element: Element): boolean => {
  if (element.firstChild) return false;
  const isOpener = (given: Element | null) =>
    given !== null &&
    tagOf(given) === 'p' &&
    !given.firstChild &&
    (given.hasAttribute('data-editor-node') ||
      given.hasAttribute('data-indent'));
  const next = element.nextElementSibling;
  if (isOpener(element)) {
    return (
      next !== null &&
      isListTag(tagOf(next)) &&
      next.hasAttribute(`${OWN}list-id`)
    );
  }
  if (element.hasAttributes()) return false;
  let before = element.previousElementSibling;
  let last: Element | null = null;
  while (before && isListTag(tagOf(before))) {
    last = before;
    before = before.previousElementSibling;
  }
  return last?.hasAttribute(`${OWN}list-id`) === true && isOpener(before);
};

const languageOf = (element: Element): string | undefined =>
  element.getAttribute(`${OWN}language`) ||
  element.getAttribute('data-lang') ||
  /(?:^|\s)language-(\S+)/.exec(element.getAttribute('class') ?? '')?.[1] ||
  undefined;
/** What the element of a code block says about it. */
const codePropsOf = (element: Element): Own => {
  const code = element.querySelector('code');
  const language = languageOf(element) ?? (code && languageOf(code));
  const meta = element.getAttribute(`${OWN}code-meta`);
  return { ...(language && { language }), ...(meta && { meta }) };
};
/** The text of a code block, which keeps the line endings that a parser takes away. */
const codeOf = (element: Element): string => {
  const text = codeTextOf(element);
  const wanted =
    integerOf(element.getAttribute(`${OWN}code-trailing-newlines`)) ?? 0;
  const own = /\n*$/.exec(text)?.[0].length ?? 0;
  return text + '\n'.repeat(Math.max(0, wanted - own));
};

/** Reads the content of an element into the blocks of a Plate document. */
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
  const optionsOf = (key: string): Readonly<Record<string, unknown>> =>
    codecs?.options.get(key) ?? {};
  const indentOptions = optionsOf('indent');
  const listOptions = optionsOf('list');
  const typesOf = (options: Readonly<Record<string, unknown>>) =>
    options.targetPlugins ? indentTargetTypes(options) : undefined;
  /** The types whose blocks can be list items. */
  const listTypes = new Set(typesOf(listOptions) ?? ['paragraph', 'image']);
  /** The types whose blocks can have an indent. */
  const indentTypes = new Set(typesOf(indentOptions) ?? listTypes);
  const isGoogleDocs = /docs-internal-guid/i.test(source);
  const stateOf = createStateReader(editor);
  const schemes = resolveLinkSchemes(codecs, stateOf);
  const roots: Record<string, Descendant[]> = {};
  let hasLost = false;

  const out = new Builder({ isSlice, readsNbsp: isClipboard || isSlice });
  const { hasBlocks, walk } = createWalker<RuleScope>(out, {
    element: (element, tag, scope) => readElement(element, tag, scope),
    kindOf: (element, tag) => {
      if (isHidden(element, tag)) return 'void';
      const isInLine = isInlineTag(tag);
      const [codec] = codecsOf(element, tag, 'element');
      if (codec) {
        if (codec.isInline) return codec.isVoid ? 'void' : 'inline';
        return isInLine ? 'cut' : 'block';
      }
      return isInLine ? 'inline' : 'block';
    },
  });
  const properties = createPropertyReader(
    {
      codecs,
      indent: known.has('indent') ? resolveIndentOptions(indentOptions) : null,
      isClipboard,
      isGoogleDocs,
      known,
      report,
      source,
      stateOf,
    },
    hasBlocks
  );
  const { codecsOf, cssOf, entered, indentOf, propsOf, reportUnknown, styled } =
    properties;
  const { joinLists, listPropsOf, newId, noteStart } = createListReader(
    properties,
    codecs?.readMarker
  );

  /** The scope of content that starts anew, as in a code block or a caption. */
  const plain = (scope: RuleScope): RuleScope => ({
    ...scope,
    isCode: false,
    isRaw: scope.isPre,
    marks: {},
    weight: 400,
  });
  /** The scope of content whose lists have nothing to do with those around. */
  const apart = (scope: RuleScope): RuleScope => ({
    ...scope,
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
  /** The scope of an element whose text has nothing to do with the text around it. */
  const fresh = (element: Element, { isPre, isRtl }: RuleScope): RuleScope =>
    entered(element, { ...base, isPre, isRaw: isPre, isRtl });
  /** Reports an element without a meaning, unless a plugin left it out on purpose. */
  const lose = (message: string, element: Element, tag: string) => {
    if (codecsOf(element, tag, 'element').some((codec) => codec.decodeOnly)) {
      return;
    }
    hasLost = true;
    report({ kind: 'element', message, owner: 'core:html', tag });
  };

  /** Code holds only text, so what Plate's own elements in it say is lost. */
  const readCode = (element: Element): Descendant[] => {
    for (const inner of Array.from(element.querySelectorAll('*'))) {
      const tag = tagOf(inner);
      reportUnknown(inner, tag);
      if (/^(?:audio|iframe|img|video)$/.test(tag)) {
        lose(`Code cannot hold <${tag}>.`, inner, tag);
      }
    }
    return [{ text: codeOf(element) }];
  };
  const blocksOf = (body: () => void, isApart = false): Descendant[] =>
    joinLists(out.collect(body, isApart));
  /** The text of an element in one line, and the other blocks that stand in it. */
  const lineOf = (element: Element, scope: RuleScope) => {
    const blocks: Descendant[] = [];
    const kids: Descendant[] = [];
    let hasLine = false;
    const read = () => walk(element, scope);
    const isLine = !hasBlocks(element);
    const all = blocksOf(
      isLine ? () => out.open(paragraph(), read) : read,
      true
    );
    for (const block of all) {
      const isText =
        isElementNode(block) &&
        (block.type === 'codeBlock' ||
          block.type === 'heading' ||
          block.type === 'paragraph' ||
          HEADING.test(block.type));
      if (!isText) {
        blocks.push(block);
        continue;
      }
      if (hasLine) addToLine(kids, { text: '\n' });
      for (const kid of block.children) addToLine(kids, kid);
      hasLine = true;
    }
    return { blocks, kids };
  };

  const transparent: Rule = (element, _tag, scope) => {
    out.boundary();
    walk(element, scope);
    out.boundary();
  };

  /** Reads an element with the codec of a plugin, unless the codec declines. */
  const claim = (
    codec: HtmlCodec,
    element: Element,
    tag: string,
    scope: RuleScope
  ): boolean => {
    const claimed = new Set<unknown>();
    const view = elementView(element);
    const pluginState = stateOf(codec.pluginKey) ?? codec.pluginState;
    const preserve = (...names: unknown[]) => {
      for (const name of names) claimed.add(name);
    };
    const given = codec.decode
      ? codec.decode({
          decodeInline: (child: Element) => {
            const { blocks, kids } = lineOf(child, fresh(child, scope));
            return [...kids, ...blocks];
          },
          element: view,
          html: source,
          pluginState,
          preserve,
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
      drop(element, tag, scope);
      return true;
    }
    if (!isObj(given)) return false;

    if (!codec.continuation) {
      for (const name of element.getAttributeNames()) {
        const isIndent =
          known.has('indent') &&
          /^data-editor-html-indent(?:-start)?$/.test(name);
        if (!name.startsWith(OWN) || claimed.has(name) || isIndent) continue;
        report({
          attribute: name,
          kind: 'attribute',
          message: `Dropped "${name}".`,
          owner: codec.key,
          tag,
        });
      }
    }
    const { children, contentRoots, ...props } = given;
    if (isObj(contentRoots)) {
      const childRoots: Record<string, string> = {};
      for (const [slot, content] of Object.entries(contentRoots)) {
        if (!isSafeObjectKey(slot) || !isObj(content)) continue;
        // A codec may give the view of an element, which finds the element itself.
        const place = (content as unknown as Element).closest('*');
        if (!place) continue;
        const name = newId('root');
        childRoots[slot] = name;
        roots[name] = blocksOf(() => walk(place, fresh(place, scope)), true);
        // What a root holds is no content of the element around it.
        if (place === element) place.replaceChildren();
        else place.remove();
      }
      props.childRoots = childRoots;
    }
    const kids = Array.isArray(children)
      ? filled(children as Descendant[])
      : null;
    if (codec.createsElement) {
      createBlock(codec, element, tag, scope, { kids, props });
      return true;
    }
    const type = (isString(props.type) && props.type) || codec.key;
    if (codec.isInline) {
      const isBlockTag = !isInlineTag(tag);
      if (kids || codec.isVoid) {
        const inner = codec.isMarkableVoid
          ? [{ ...scope.marks, text: '' }]
          : kids;
        out.inline(
          { ...props, children: inner ?? [{ text: '' }], type },
          isBlockTag
        );
      } else {
        out.wrap({ ...props, children: [], type }, () => walk(element, scope));
      }
      return true;
    }
    const own = out.isInText
      ? indentTypes.has(type) && { ...scope.side, ...indentOf(element, scope) }
      : propsOf(element, tag, scope);
    const block = { ...own, ...props, children: [], type };
    if (kids || codec.isVoid) {
      out.add({ ...block, children: kids ?? [{ text: '' }] }, isInlineTag(tag));
    } else if (codec.isBlockOnly || hasBlocks(element)) {
      const inner = blocksOf(() => walk(element, scope));
      out.add({ ...block, children: filled(inner) });
    } else out.open(block, () => walk(element, plain(scope)));
    return true;
  };
  /** Leaves out an element that a plugin refuses, but not the text that stands for it. */
  const drop: Rule = (element, tag, scope) => {
    hasLost = true;
    if (tag === 'img') {
      const alt = element.getAttribute('alt');
      if (alt) out.text(alt, scope.marks);
    } else if (tag === 'iframe') {
      if (!element.getAttribute('src')) walk(element, scope);
    } else if (tag === 'figure') {
      const caption = element.querySelector('figcaption');
      if (caption) {
        out.box(paragraph, () => walk(caption, fresh(caption, scope)));
      }
    }
  };
  /** Puts properties on the first block in an element, or makes one for them. */
  const createBlock = (
    codec: HtmlCodec,
    element: Element,
    tag: string,
    scope: RuleScope,
    { kids, props }: Readonly<{ kids: Descendant[] | null; props: Own }>
  ): void => {
    const own = { ...propsOf(element, tag, scope), ...props };
    const type = (isString(props.type) && props.type) || 'paragraph';
    if (kids) {
      out.add({ ...own, children: kids, type });
      return;
    }
    const blocks = blocksOf(() => walk(element, scope));
    const [first] = blocks;
    const takesProps =
      isElementNode(first) &&
      first.type === 'paragraph' &&
      Object.keys(first).every(
        (key) => key === 'type' || key === 'children' || !(key in props)
      );
    out.add(
      takesProps
        ? { ...own, ...first }
        : { ...own, children: [{ text: '' }], type }
    );
    for (const block of takesProps ? blocks.slice(1) : blocks) {
      if (isElementNode(block)) out.add(continued(codec, element, tag, block));
    }
  };
  const continued = (
    codec: HtmlCodec,
    element: Element,
    tag: string,
    block: ElementNode
  ): ElementNode => {
    const claimed = new Set<string>();
    const given = codec.continuation?.({
      block,
      element: elementView(element),
      html: source,
      pluginState: stateOf(codec.pluginKey) ?? codec.pluginState,
      preserve: (...names: string[]) => {
        for (const name of names) claimed.add(name);
      },
      tag,
    });
    if (!isObj(given)) return block;
    if (indentTypes.has(block.type)) return { ...block, ...given };
    for (const name of claimed) {
      if (!element.hasAttribute(name)) continue;
      report({
        attribute: name,
        kind: 'attribute',
        message: `Dropped "${name}".`,
        owner: codec.key,
        tag,
      });
    }
    return block;
  };

  const link: Rule = (element, tag, scope) => {
    const href = element.getAttribute('href')?.trim();
    const safe = href ? decideSafeUrl('navigation', href) : null;
    if (safe?.ok) {
      const { url } = safe;
      const scheme = /^([a-z][a-z\d+.-]*):/i.exec(url)?.[1].toLowerCase();
      if (scheme && schemes && !schemes.includes(scheme)) {
        report({
          action: 'unwrapped',
          kind: 'attribute',
          message: `Disallowed scheme "${scheme}".`,
          owner: 'link',
          tag,
        });
      } else if (known.has('link')) {
        const target = element.getAttribute('target') ?? '';
        const own = { ...(TARGET.test(target) && { target }), url };
        out.wrap({ ...own, children: [], type: 'link' }, () =>
          walk(element, scope)
        );
        return;
      }
    }
    walk(element, scope);
  };
  const image: Rule = (element, tag, scope) => {
    const type =
      codecs?.imageType ?? (known.has('image') ? 'image' : undefined);
    if (!type) {
      lose('No mapping for <img>.', element, tag);
      return;
    }
    const address = element.getAttribute('src')?.trim();
    const safe = address ? decideSafeUrl('image', address) : null;
    const alt = element.getAttribute('alt');
    if (safe?.ok) {
      const own = {
        ...(indentTypes.has(type) && scope.side),
        ...(alt && { alt }),
        url: safe.url,
      };
      out.add({ ...own, children: [{ text: '' }], type }, true);
    } else if (alt) out.text(alt, scope.marks);
  };
  const embed: Rule = (element, tag, scope) => {
    if (tag !== 'iframe') lose(`No mapping for <${tag}>.`, element, tag);
    else if (codecs?.admitsIframe) walk(element, scope);
    else lose('Removed unsafe HTML element <iframe>.', element, tag);
  };
  const canvas: Rule = (element, tag, scope) => {
    report({
      action: 'unwrapped',
      kind: 'element',
      message: 'Unwrapped <canvas>.',
      owner: 'core:html',
      tag,
    });
    walk(element, scope);
  };

  const readList = (
    element: Element,
    tag: string,
    scope: RuleScope,
    host?: ListHost
  ): void => {
    const inner = isGoogleDocs ? { ...scope, marks: {} } : scope;
    if (!hasList) {
      transparent(element, tag, inner);
      return;
    }
    const hasItems = childOf(element, 'li') !== undefined;
    const { depth } = scope;
    const id = scope.listId ?? newId('list');
    const list: ListPlace = {
      depth,
      element,
      host,
      id,
      isFirst: true,
      isNew: scope.listId === undefined,
      tag,
    };
    const next: RuleScope = {
      ...inner,
      depth: hasItems ? depth + 1 : depth,
      list,
      listId: id,
    };
    if (hasItems) {
      out.boundary();
      walk(element, next);
      out.boundary();
      return;
    }
    const [first, ...rest] = blocksOf(() => walk(element, next));
    if (!isElementNode(first)) return;
    const props = listPropsOf(element, scope, list) ?? {};
    out.add(placeOf({ level: depth, own: {}, props }, list)(first, true));
    for (const block of rest) if (isElementNode(block)) out.add(block);
  };

  /** Gives the first block of a list item its marker, and puts the others under it. */
  const placeOf =
    (
      { level, own, props }: Readonly<{ level: number; own: Own; props: Own }>,
      list?: ListPlace
    ) =>
    (given: ElementNode, isHead: boolean): ElementNode => {
      let block = given;
      const host = list?.host;
      if (!isHead) {
        if (!indentTypes.has(block.type)) {
          for (const key of Object.keys(own)) {
            report({
              attribute: key,
              kind: 'attribute',
              message: `Omitted "${key}" on "${block.type}".`,
              owner: 'list',
              tag: 'li',
            });
          }
          return block;
        }
        if (Number.isSafeInteger(level + 1)) {
          const indent = Math.max(level + 1, num(block.indent));
          return { ...own, ...block, indent };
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
      if (host && block.type === 'paragraph') {
        block = { ...host.props, ...block, type: host.type };
      }
      const isToggle =
        list && block.type === 'details' && hasClass(list.element, 'toggle');
      if (block.listId || isToggle) return block;
      if (!listTypes.has(block.type)) {
        const isHeading = block.type === 'heading' || HEADING.test(block.type);
        if (!isHeading || !listTypes.has('paragraph')) {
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
  const readItem: Rule = (element, tag, scope) => {
    const { list } = scope;
    const isChecked = list && takeCheckbox(element, list.tag);
    const props = hasList ? listPropsOf(element, scope, list, isChecked) : null;
    const own = propsOf(element, tag, scope, props?.indent === undefined);
    const level = num(props?.indent, scope.depth);
    const inner: RuleScope = {
      ...(isGoogleDocs
        ? { ...scope, marks: {} }
        : styled(element, tag, scope, false)),
      isCode: false,
      isRaw: scope.isPre,
      list: undefined,
      side: undefined,
    };
    const host = list?.host;
    if (list) list.isFirst = false;
    if (host?.isCode) {
      const rest = indentTypes.has(host.type)
        ? props
        : without(props ?? {}, 'indent');
      out.add({
        ...host.props,
        ...own,
        ...rest,
        children: readCode(element),
        type: host.type,
      });
      return;
    }
    if (!props) {
      const place = (block: ElementNode) =>
        indentTypes.has(block.type) ? { ...own, ...block } : block;
      if (hasBlocks(element)) out.item(place, () => walk(element, inner));
      else {
        out.open({ ...own, ...paragraph() }, () => walk(element, inner));
      }
      return;
    }
    const listId = isString(props.listId) ? props.listId : undefined;
    out.item(placeOf({ level, own, props }, list), () =>
      walk(element, { ...inner, depth: level + 1, listId })
    );
  };

  const readDetails: Rule = (element, tag, scope) => {
    if (!known.has('details')) {
      readBox(element, tag, scope);
      return;
    }
    const summary = childOf(element, 'summary');
    const only = summary && onlyChildOf(summary);
    const heading = only && HEADING.test(tagOf(only)) ? only : undefined;
    const title = heading ?? summary;
    const outer = summary ? entered(summary, scope) : scope;
    const { blocks, kids } = title
      ? lineOf(title, fresh(title, outer))
      : { blocks: [], kids: [] };
    const level =
      heading && known.has('heading') ? Number(tagOf(heading)[1]) : undefined;
    const body = blocksOf(() => walk(element, apart(scope), summary));
    out.add({
      ...propsOf(element, tag, scope),
      children: [
        { ...(level && { level }), children: filled(kids), type: 'summary' },
        ...blocks,
        ...body,
      ],
      type: 'details',
    });
  };

  /** Reads columns, and says whether the element was one or a group of them. */
  const readColumns = (
    element: Element,
    tag: string,
    scope: RuleScope
  ): boolean => {
    const isGroup = element.hasAttribute(`${OWN}column-group`);
    if (!isGroup && !element.hasAttribute(`${OWN}column`)) return false;
    const own = propsOf(element, tag, scope);
    const blocks = blocksOf(() => walk(element, scope));
    if (isGroup) {
      out.add({ ...own, children: filled(blocks), type: 'columnGroup' });
      return true;
    }
    const given = element.getAttribute(`${OWN}column-width`);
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
    return true;
  };

  /** Reads a block without a meaning of its own, such as a `div`. */
  const readBox: Rule = (element, tag, scope) => {
    if (
      tag === 'div' &&
      known.has('columnGroup') &&
      readColumns(element, tag, scope)
    ) {
      return;
    }
    reportUnknown(element, tag);
    const inner = styled(element, tag, scope, false);
    if (element.getAttribute('data-editor') === 'true' || hasBlocks(element)) {
      out.box(paragraph, () => walk(element, inner));
      return;
    }
    const list = hasList ? listPropsOf(element, scope) : null;
    const own = {
      ...propsOf(element, tag, scope, list?.indent === undefined),
      ...list,
    };
    out.box(
      () => ({ ...own, ...paragraph() }),
      () => walk(element, inner),
      Object.keys(own).length > 0
    );
  };

  const readParagraph: Rule = (element, tag, scope) => {
    if (hasList && isStray(element)) return;
    const css = cssOf(element);
    const list = hasList ? listPropsOf(element, scope) : null;
    if (known.has('codeBlock') && isCodeElement(element, css)) {
      addCode(element, list);
      return;
    }
    reportUnknown(element, tag);
    const isCode = MONOSPACE.test(css['font-family']?.trim() ?? '');
    const inner = styled(
      element,
      tag,
      { ...scope, isCode, isRaw: scope.isPre || isCode },
      true
    );
    if (out.isInText) {
      transparent(element, tag, inner);
      return;
    }
    const shade = scope.marks.backgroundColor;
    const hasShade =
      known.has('paragraphShading') &&
      isString(shade) &&
      !(isClipboard && canvasWhite(shade));
    const own = {
      ...(hasShade && { paragraphShading: shade }),
      ...propsOf(element, tag, scope, list?.indent === undefined),
    };
    out.open(
      { ...own, ...list, ...paragraph() },
      () => walk(element, { ...inner, side: sideOf(own) }),
      () => ({ ...own, ...paragraph() })
    );
  };
  const addCode = (element: Element, list: Own | null): void => {
    out.add({
      ...(indentTypes.has('codeBlock') && list),
      ...codePropsOf(element),
      children: readCode(element),
      type: 'codeBlock',
    });
  };
  const readPre: Rule = (element, _tag, scope) => {
    const inside = hasList ? listInside(element) : null;
    if (!inside) {
      addCode(element, hasList ? listPropsOf(element, scope) : null);
      return;
    }
    readList(inside, tagOf(inside), scope, {
      isCode: true,
      props: codePropsOf(element),
      type: 'codeBlock',
    });
  };
  const readHeading: Rule = (element, tag, scope) => {
    const level = Number(tag[1]);
    const isKnown = known.has('heading') || known.has(tag);
    const hasLevel = codecs?.hasHeadingType ?? known.has('heading');
    const type = isKnown ? (hasLevel ? 'heading' : tag) : 'paragraph';
    const list = hasList ? listPropsOf(element, scope) : null;
    const own = {
      ...propsOf(element, tag, scope, list?.indent === undefined),
      ...(isKnown && hasLevel && { level }),
    };
    const inside = hasList ? listInside(element) : null;
    if (inside) {
      readList(inside, tagOf(inside), scope, {
        isCode: false,
        props: own,
        type,
      });
      return;
    }
    const inner: RuleScope = {
      ...scope,
      heading: isKnown ? level : -1,
      isCode: false,
      isRaw: scope.isPre,
      side: sideOf(own),
      weight: 700,
    };
    out.open(
      { ...own, ...(indentTypes.has(type) && list), children: [], type },
      () => walk(element, inner),
      () => ({ ...own, children: [], type })
    );
  };
  const readQuote: Rule = (element, tag, scope) => {
    const list = hasList ? listPropsOf(element, scope) : null;
    const blocks = blocksOf(() => walk(element, apart(scope)));
    out.add({
      ...propsOf(element, tag, scope, list?.indent === undefined),
      ...(indentTypes.has('blockquote') && list),
      children: blocks.length
        ? blocks
        : [{ children: [{ text: '' }], type: 'paragraph' }],
      type: 'blockquote',
    });
  };
  const readRule: Rule = (element, tag, scope) => {
    const type =
      known.has('horizontalRule') && !known.has('hr') ? 'horizontalRule' : 'hr';
    const own = propsOf(element, tag, scope);
    out.add({ ...own, children: [{ text: '' }], type });
  };
  const readTable: Rule = (element, tag, scope) => {
    if (!known.has('table')) {
      transparent(element, tag, scope);
      return;
    }
    const caption = childOf(element, 'caption');
    if (caption) {
      const inner = entered(caption, scope) as RuleScope;
      out.box(paragraph, () => walk(caption, inner));
    }
    const hasCellType = codecs?.hasTableTypes ?? true;
    out.add({
      ...propsOf(element, tag, scope, false),
      ...readHtmlTable(element, {
        cellTypeOf: (isHeader) =>
          hasCellType ? 'tableCell' : isHeader ? 'th' : 'td',
        contentOf: (cell) => {
          const inner = entered(cell, apart(scope));
          const { isPre } = inner;
          const next = { ...inner, isCode: false, isRaw: isPre };
          const { marks, ...rest } = styled(cell, tagOf(cell), next, false);
          // The cell itself has its color, so its text does not repeat it.
          const own = { ...rest, marks: without(marks, 'backgroundColor') };
          return blocksOf(() => walk(cell, own));
        },
        cssOf,
        isClipboard,
        rowType: (codecs?.hasRowType ?? true) ? 'tableRow' : 'tr',
      }),
    });
  };

  const rules = new Map<string, Rule>([
    ['a', link],
    ['audio', embed],
    ['blockquote', readQuote],
    ['canvas', canvas],
    ['details', readDetails],
    ['hr', readRule],
    ['iframe', embed],
    ['img', image],
    ['li', readItem],
    ['ol', readList],
    ['p', readParagraph],
    ['pre', readPre],
    ['table', readTable],
    ['ul', readList],
    ['video', embed],
  ]);
  const inline: Rule = (element, tag, scope) => {
    reportUnknown(element, tag);
    const inner = styled(element, tag, scope);
    const isCode = scope.isCode || tag === 'code';
    const next = { ...inner, isCode, isRaw: scope.isPre || isCode };
    walk(element, isCode === scope.isCode ? inner : next);
  };
  const ruleOf = (tag: string): Rule => {
    if (HEADING.test(tag)) return readHeading;
    if (BLOCK_TAGS.has(tag)) return readBox;
    return PLAIN_TAGS.has(tag) ? transparent : inline;
  };

  const readElement: Rule = (element, tag, outer) => {
    if (tag === 'br') {
      const isHint = hasClass(element, 'Apple-interchange-newline');
      if (!isHint) out.br(outer.marks);
      return;
    }
    if (isHidden(element, tag)) return;
    if (
      isSlice &&
      hasClass(element, 'Apple-converted-space') &&
      element.textContent === '\u00A0'
    ) {
      out.text(' ', outer.marks, true);
      return;
    }
    const scope = entered(element, outer) as RuleScope;
    if (
      isGoogleDocs &&
      tag === 'b' &&
      element.getAttribute('id')?.startsWith('docs-internal-guid')
    ) {
      walk(element, scope);
      return;
    }
    for (const codec of codecsOf(element, tag, 'element')) {
      if (claim(codec, element, tag, scope)) return;
    }
    const rule = rules.get(tag) ?? ruleOf(tag);
    rule(element, tag, scope);
  };

  walk(root, base);
  const nodes = joinLists(out.finish());
  const [first] = nodes;
  return {
    hasLost,
    inlineOnly:
      out.isLoose &&
      nodes.length === 1 &&
      isElementNode(first) &&
      first.type === 'paragraph',
    nodes,
    roots,
  };
};
