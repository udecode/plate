import {
  type Editor,
  type Point,
  isElementNode,
  type TextNode,
  type ElementNode,
  isTextNode,
  AuthoredPolicyPort,
  type Path,
  LockPolicyPort,
  type Descendant,
  type Transaction,
} from '../core';
import { sanitizeInterchangeUrl } from '../interchange/policy';
import type {
  BaseInputRule,
  ScriptValue,
  InsertDataInputRuleReadContext,
} from './editor-types';
import {
  isInsideCodeBlock,
  hasVetoedInlineMark,
  makeInlineMarkRule,
  isInsideLink,
  defineInputRule,
} from './input-rules';
import { getLinkHref } from './link-url';

function canReplaceAt(editor: Editor, path: Path, root?: string) {
  if (path.length > 1) {
    const parent = editor.read.node(path.slice(0, -1), root);
    return (
      parent &&
      isElementNode(parent) &&
      !editor.kit.schema.nodes.get(parent.type)?.contentPrefix?.[
        path.at(-1) ?? 0
      ]
    );
  }
  return (
    (root && root !== 'main') ||
    !editor.kit.schema.rootConstraint?.prefix[path[0]]
  );
}

function makeBlockPrefixRule(
  match: RegExp,
  getProps: (m: RegExpMatchArray) => Readonly<Record<string, unknown>>,
  extra?: { readonly on?: 'break' | 'paste' | 'space' }
): BaseInputRule {
  return {
    match,
    ...(extra?.on ? { on: extra.on } : {}),
    run: (editor, m, point) => {
      if (isInsideCodeBlock(editor, point)) return false;
      const full = m[0];
      if (!full || point.path.length < 2) return false;
      const start = point.offset - full.length;
      if (start < 0) return false;
      const blockPath = point.path.slice(0, -1);
      const props = getProps(m);
      const current = editor.read.node(blockPath, point.root);
      if (!current || !isElementNode(current)) return false;
      if (
        props.type === 'heading' &&
        (current.type === 'summary' ||
          current.type === editor.plugin({ key: 'heading' }).schema.type)
      ) {
        if (current.level === props.level) return false;
      } else if (!canReplaceAt(editor, blockPath, point.root)) return false;
      if (
        props.type === 'heading' &&
        !editor.plugin({ key: 'heading' }).read.canSetLevel(props.level)
      ) {
        return false;
      }
      const committed = editor.tx((tx) => {
        tx.deleteText(point.path, start, full.length, point.root);
        if (props.type === 'heading') {
          tx.plugin({ key: 'heading' }).setLevel(props.level, {
            at: blockPath,
            root: point.root,
          });
        } else tx.setNodeProps(blockPath, props, point.root);
        const nextPoint: Point = {
          offset: start,
          path: point.path,
          ...(point.root !== undefined ? { root: point.root } : {}),
        };
        tx.setSelection({
          anchor: nextPoint,
          focus: nextPoint,
          kind: 'text',
          ...(point.root !== undefined ? { root: point.root } : {}),
        });
      });
      return committed !== null;
    },
  };
}

function insertInlineLinkInTx(
  tx: import('../core').Transaction,
  point: Point,
  start: number,
  deleteLen: number,
  leafTextLen: number,
  label: string,
  safeUrl: string,
  trailingPrefix = ''
): { readonly afterIdx: number; readonly afterOffset: number } {
  const parentPath = point.path.slice(0, -1);
  const leafIdx = point.path.at(-1) ?? 0;
  const hasTrailing = start + deleteLen < leafTextLen;
  if (deleteLen > 0) {
    tx.deleteText(point.path, start, deleteLen, point.root);
  }
  const linkNode: ElementNode = {
    children: [{ text: label }],
    type: 'link',
    url: safeUrl,
  };
  const afterIdx = leafIdx + 2;
  if (start === 0 && !hasTrailing) {
    tx.insertNodes(
      parentPath,
      leafIdx + 1,
      [linkNode, { text: trailingPrefix }],
      point.root
    );
  } else if (hasTrailing && start > 0) {
    tx.splitLeaf(point.path, start, point.root);
    if (trailingPrefix.length > 0) {
      tx.insertText(
        [...parentPath, leafIdx + 1],
        0,
        trailingPrefix,
        point.root
      );
    }
    tx.insertNodes(parentPath, leafIdx + 1, [linkNode], point.root);
  } else if (hasTrailing && start === 0) {
    if (trailingPrefix.length > 0) {
      tx.insertText(point.path, 0, trailingPrefix, point.root);
    }
    tx.insertNodes(parentPath, leafIdx, [{ text: '' }, linkNode], point.root);
  } else {
    tx.insertNodes(
      parentPath,
      leafIdx + 1,
      [linkNode, { text: trailingPrefix }],
      point.root
    );
  }
  return { afterIdx, afterOffset: trailingPrefix.length };
}

function makeInlineLinkRule(): BaseInputRule {
  return {
    inline: true,
    match: /\)$/,
    run: (editor, _, point, ctx) => {
      if (isInsideCodeBlock(editor, point) || isInsideLink(editor, point)) {
        return false;
      }
      const path = point.path.slice(0, -1);
      const parent =
        ctx?.getBlockEntry()?.[0] ?? editor.read.node(path, point.root);
      if (!parent || !isElementNode(parent)) return false;
      const end = point.path.at(-1) ?? -1;
      const last = parent.children[end];
      if (!last || !isTextNode(last)) return false;
      let first = end;
      let text = last.text.slice(0, point.offset);
      while (!text.includes('[') && first > 0) {
        const prev = parent.children[first - 1];
        if (!isTextNode(prev)) break;
        text = prev.text + text;
        first -= 1;
      }
      const match = /\[([^[\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)$/.exec(text);
      if (!match || text[match.index - 1] === '!') return false;
      const url = getLinkHref(match[2], {
        allowedSchemes: editor
          .plugin({ key: 'link' })
          .state.get('allowedSchemes'),
      });
      if (!url) return false;
      const start = parent.children[first];
      if (!isTextNode(start)) return false;
      const children: TextNode[] = [];
      let offset = 0;
      const from = match.index + 1;
      const to = from + match[1].length;
      for (let i = first; i <= end; i++) {
        const leaf = parent.children[i];
        if (!isTextNode(leaf) || hasVetoedInlineMark(leaf)) return false;
        const part = leaf.text.slice(
          Math.max(0, from - offset),
          Math.max(0, to - offset)
        );
        if (part) children.push({ ...leaf, text: part });
        offset += leaf.text.length;
      }
      return (
        editor.tx((tx) => {
          tx.removeNodes(path, first, end - first + 1, point.root);
          tx.insertNodes(
            path,
            first,
            [
              { ...start, text: start.text.slice(0, match.index) },
              { children, type: 'link', url },
              { ...last, text: last.text.slice(point.offset) },
            ],
            point.root
          );
          const next = { ...point, path: [...path, first + 2], offset: 0 };
          tx.setSelection({
            anchor: next,
            focus: next,
            kind: 'text',
            root: point.root,
          });
        }) !== null
      );
    },
  };
}

function trimLinkTail(token: string) {
  const opening = '([{<';
  const closing = ')]}>';
  const balance = [0, 0, 0, 0];
  for (const char of token) {
    const open = opening.indexOf(char);
    const close = closing.indexOf(char);
    if (open !== -1) balance[open] += 1;
    if (close !== -1) balance[close] -= 1;
  }
  let end = token.length;
  while (end) {
    const char = token[end - 1];
    const close = closing.indexOf(char);
    if (close !== -1 && balance[close] < 0) balance[close] += 1;
    else if (!'.,;:!?"\''.includes(char)) break;
    end -= 1;
  }
  return token.slice(0, end);
}

/** Markdown input rule builders for applying bold marks. */
export const BoldRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (opts?: { readonly variant?: '*' | '_' }) =>
      makeInlineMarkRule(
        opts?.variant === '_' ? /__([^_]+)__$/ : /\*\*([^*]+)\*\*$/,
        { bold: true },
        opts?.variant === '_' ? { noIntrawordOpener: true } : undefined
      ),
  });
/** Markdown input rule builders for applying italic marks. */
export const ItalicRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (opts?: { readonly variant?: '*' | '_' }) =>
      makeInlineMarkRule(
        opts?.variant === '_' ? /_([^_]+)_$/ : /\*([^*]+)\*$/,
        { italic: true },
        opts?.variant === '_' ? { noIntrawordOpener: true } : undefined
      ),
  });
/** Markdown input rule builders for applying inline code marks. */
export const CodeRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (opts?: Pick<BaseInputRule, 'enabled'>) => ({
      ...makeInlineMarkRule(/`([^`]+)`$/, { code: true }),
      ...opts,
    }),
  });
/** Markdown input rule builders for applying strikethrough marks. */
export const StrikethroughRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: () => makeInlineMarkRule(/~~([^~]+)~~$/, { strikethrough: true }),
  });
/** Markdown input rule builders for applying text highlight marks. */
export const HighlightRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: { readonly variant?: string }) =>
      makeInlineMarkRule(/[=]=([^=]+)==$/, { highlight: true }),
  });
/** Markdown input rule builders for applying subscript and superscript marks. */
export const ScriptRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (opts?: { readonly value?: ScriptValue }) =>
      makeInlineMarkRule(
        opts?.value === 'sup'
          ? /(?<![^a-zA-Z0-9)\s])\^([a-zA-Z0-9]+[+-]?)\^$/
          : /(?<![^a-zA-Z0-9)\s])~([a-zA-Z0-9]+[+-]?)~$/,
        {
          script: opts?.value === 'sup' ? 'sup' : 'sub',
        }
      ),
  });
/** Markdown input rule builders for combined bold-italic marks. */
export const MarkComboRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (opts?: { readonly variant?: string }) => {
      switch (opts?.variant) {
        case 'boldUnderline': {
          return makeInlineMarkRule(/__\*\*([^*]+)\*\*__$/, {
            bold: true,
            underline: true,
          });
        }
        case 'italicUnderline': {
          return makeInlineMarkRule(/__\*([^*]+)\*__$/, {
            italic: true,
            underline: true,
          });
        }
        case 'boldItalicUnderline': {
          return makeInlineMarkRule(/___\*\*\*([^*]+)\*\*\*___$/, {
            bold: true,
            italic: true,
            underline: true,
          });
        }
        default: {
          return makeInlineMarkRule(/\*\*\*([^*]+)\*\*\*$/, {
            bold: true,
            italic: true,
          });
        }
      }
    },
  });
/** Markdown input rule builders converting leading hash prefixes into headings. */
export const HeadingRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>) =>
      makeBlockPrefixRule(/^(#{1,6})\s$/, (m) => ({
        level: Math.min(6, Math.max(1, m[1]?.length ?? 1)),
        type: 'heading',
      })),
  });
/** Markdown input rule builders converting leading quote prefixes into blockquotes. */
export const BlockquoteRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>): BaseInputRule => ({
      match: /^>\s$/,
      run: (editor, m, point) => {
        if (isInsideCodeBlock(editor, point)) return false;
        const full = m[0];
        if (!full || point.path.length < 2) return false;
        const start = point.offset - full.length;
        if (start < 0) return false;
        const blockPath = point.path.slice(0, -1);
        const block = editor.read.node(blockPath, point.root);
        if (!block || !isElementNode(block)) return false;
        if (!canReplaceAt(editor, blockPath, point.root)) return false;
        let wrapped = false;
        const committed = editor.tx((tx) => {
          tx.deleteText(point.path, start, full.length, point.root);
          wrapped = Boolean(
            tx.nodes.wrap(
              { children: [], type: 'blockquote' },
              {
                at: blockPath,
                ...(point.root !== undefined ? { root: point.root } : {}),
              }
            )
          );
          if (!wrapped) return;
          const nextPoint: Point = {
            offset: 0,
            path: [...blockPath, 0, 0],
            ...(point.root !== undefined ? { root: point.root } : {}),
          };
          tx.setSelection({
            anchor: nextPoint,
            focus: nextPoint,
            kind: 'text',
            ...(point.root !== undefined ? { root: point.root } : {}),
          });
        });
        return committed !== null && wrapped;
      },
    }),
  });
/** Markdown input rule builders converting divider tokens into horizontal rules. */
export const HorizontalRuleRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>): BaseInputRule => ({
      match: /^(?:---|—-|___ |\*\*\* )$/,
      inline: true,
      run: (editor, m, point, ctx) => {
        if (isInsideCodeBlock(editor, point)) return false;
        const full = m[0];
        if (!full || point.path.length < 2) return false;
        const blockPath = point.path.slice(0, -1);
        const parentPath = blockPath.slice(0, -1);
        const blockIdx = blockPath.at(-1) ?? 0;
        const fallback = (
          editor.kit.schemaConfig?.root as {
            default?: { type: string; properties?: { locked?: boolean } };
          }
        )?.default;
        if (
          !parentPath.length &&
          fallback &&
          (fallback.properties?.locked ||
            editor.kit.schema.getElementBehavior(fallback.type).readOnly)
        ) {
          return false;
        }
        const variant = full.startsWith('—') ? '-' : full[0];
        if (
          Array.isArray(_opts?.variants) &&
          !_opts.variants.includes(variant)
        ) {
          return false;
        }
        const block =
          ctx?.getBlockEntry()?.[0] ?? editor.read.node(blockPath, point.root);
        if (
          !block ||
          !isElementNode(block) ||
          block.type === 'summary' ||
          !block.children.every(isTextNode) ||
          block.children.map((leaf) => leaf.text).join('') !== full ||
          !canReplaceAt(editor, blockPath, point.root)
        ) {
          return false;
        }
        const committed = editor.tx((tx) => {
          const suggesting =
            editor.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting';
          if (suggesting) {
            tx.removeNodes(parentPath, blockIdx, 1, point.root);
          } else {
            for (let i = block.children.length - 1; i >= 0; i--) {
              const leaf = block.children[i];
              if (isTextNode(leaf)) {
                tx.deleteText(
                  [...blockPath, i],
                  0,
                  leaf.text.length,
                  point.root
                );
              }
            }
            tx.setNodeProps(blockPath, { type: 'horizontalRule' }, point.root);
          }
          const parent = parentPath.length
            ? tx.nodes.get(parentPath, point.root)?.[0]
            : undefined;
          const rootSpec = editor.kit.schemaConfig?.root as
            | { default?: { type: string } }
            | undefined;
          const type =
            parent && isElementNode(parent)
              ? tx.schema.createDefaultChild(parent).type
              : (tx.schema.rootConstraint?.remainderDefault?.type ??
                rootSpec?.default?.type);
          const following = tx.schema.create(type ?? 'paragraph');
          const nextIndex = blockIdx + (suggesting ? 2 : 1);
          tx.insertNodes(
            parentPath,
            blockIdx + 1,
            suggesting
              ? [tx.schema.create('horizontalRule'), following]
              : [following],
            point.root
          );
          const nextPoint = tx.points.start(
            [...parentPath, nextIndex],
            point.root
          );
          if (!nextPoint) return;
          tx.setSelection({
            anchor: nextPoint,
            focus: nextPoint,
            kind: 'text',
            ...(point.root !== undefined ? { root: point.root } : {}),
          });
        });
        return committed !== null;
      },
    }),
  });
/** Markdown input rule builders for fenced code blocks and inline auto-images. */
export const CodeBlockRules =
  /*#__PURE__*/
  Object.freeze({
    autoImage: (_opts?: Record<string, unknown>): BaseInputRule => ({
      match: /^!\[([^\]]*)\]\(([^)]+)\)$/,
      run: (editor, m, point) => {
        if (isInsideCodeBlock(editor, point)) return false;
        const full = m[0];
        const safeUrl = sanitizeInterchangeUrl(m[2] ?? '');
        if (!full || !safeUrl || point.path.length < 2) return false;
        const start = point.offset - full.length;
        if (start < 0) return false;
        const blockPath = point.path.slice(0, -1);
        const committed = editor.tx((tx) => {
          tx.deleteText(point.path, start, full.length, point.root);
          tx.setNodeProps(
            blockPath,
            { alt: m[1] ?? '', type: 'image', url: safeUrl },
            point.root
          );
        });
        return committed !== null;
      },
    }),
    markdown: (opts?: Record<string, unknown>) => {
      const normalizeLanguage =
        typeof opts?.normalizeLanguage === 'function'
          ? (opts.normalizeLanguage as (lang: string) => string | undefined)
          : undefined;
      const fence = typeof opts?.fence === 'string' ? opts.fence : '```';
      const escaped = fence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(`^${escaped}([a-z0-9_+#.-]*)$`, 'i');
      const matchFence = (value: string) => {
        const match = pattern.exec(value);
        if (!match) return undefined;
        const raw = match[1];
        const language =
          raw && (normalizeLanguage ? normalizeLanguage(raw) : raw)?.trim();
        return { type: 'codeBlock', ...(language ? { language } : {}) };
      };
      if (opts?.on === 'break') {
        return defineInputRule({
          target: 'insertBreak',
          priority: 100,
          resolve: (ctx) => {
            const block = ctx.getBlockEntry();
            if (
              !block ||
              block[0].type !== 'paragraph' ||
              !block[0].children.every(isTextNode)
            ) {
              return undefined;
            }
            const props = matchFence(ctx.getBlockStartText());
            if (
              !props ||
              !ctx.editor.kit.schema.canInsert('root', 'codeBlock')
            ) {
              return undefined;
            }
            return { path: block[1], range: ctx.getBlockStartRange(), props };
          },
          apply: ({ tx }, match) => {
            tx.text.delete({ at: match.range });
            tx.setNodeProps(match.path, match.props, match.range.root);
          },
        });
      }
      const onMatch = opts?.on === 'match';
      const rule = makeBlockPrefixRule(
        onMatch
          ? new RegExp(`^${escaped}$`)
          : new RegExp(`${pattern.source.slice(0, -1)}\\s$`, 'i'),
        (m) => matchFence(m[0].trimEnd()) ?? { type: 'codeBlock' }
      );
      return {
        ...rule,
        priority: 100,
        run(editor: Editor, m: RegExpMatchArray, point: Point) {
          const block = editor.read.node(point.path.slice(0, -1), point.root);
          if (
            !block ||
            !isElementNode(block) ||
            block.type !== 'paragraph' ||
            !block.children.every(isTextNode)
          ) {
            return false;
          }
          if (point.root) {
            for (const node of editor.read.value().children) {
              for (const [slot, root] of Object.entries(
                node.childRoots ?? {}
              )) {
                if (
                  root === point.root &&
                  editor.kit.schema.findForbiddenContentRootType?.(
                    node.type,
                    slot,
                    [{ type: 'codeBlock', children: [{ text: '' }] }]
                  )
                ) {
                  return false;
                }
              }
            }
          }
          return rule.run?.(editor, m, point);
        },
      };
    },
  });
/** Input rule builders for automatic link detection on space, break, or paste. */
export const LinkRules =
  /*#__PURE__*/
  Object.freeze({
    autolink: (opts?: Record<string, unknown>): BaseInputRule => {
      const variant =
        opts?.variant === 'break' ||
        opts?.variant === 'paste' ||
        opts?.variant === 'space'
          ? opts.variant
          : 'space';
      const customIsUrl =
        typeof opts?.isUrl === 'function'
          ? (opts.isUrl as (url: string) => boolean)
          : undefined;
      const resolveAutolinkUrl = (editor: Editor, token: string) => {
        if (customIsUrl && !customIsUrl(token)) return undefined;
        const { state } = editor.plugin({ key: 'link' });
        const parse = (value: string) => {
          const www = /^www\./i.test(value);
          const url = www ? `https://${value}` : value;
          const scheme = /^([a-z][a-z\d+.-]*):(\S+)$/i.exec(url);
          if (!scheme) return undefined;
          if (!scheme[2].startsWith('//')) {
            return /^https?$/i.test(scheme[1]) ? undefined : url;
          }
          const host = URL.parse(url)?.hostname;
          if (!host || !/[^.]/.test(host)) return undefined;
          if (www) {
            const labels = host.split('.');
            if (
              labels.length < 3 ||
              labels.includes('') ||
              !/[a-z]/i.test(labels.at(-1) ?? '')
            ) {
              return undefined;
            }
          }
          return url;
        };
        const custom = state.get('parseUrl');
        const url = custom ? custom(token, parse) : parse(token);
        return getLinkHref(url, {
          allowedSchemes: state.get('allowedSchemes'),
        });
      };

      if (variant === 'paste') {
        return {
          match: /^(\S+)(\r\n?|\n)?$/,
          on: 'paste',
          run: (editor, m, point) => {
            const sel = editor.read.selection();
            const text = m[1];
            const trailingBreak = m[2];
            if (
              trailingBreak &&
              (sel?.kind !== 'text' || !editor.read.selection.isCollapsed())
            ) {
              return false;
            }
            const url = resolveAutolinkUrl(editor, text);
            if (
              !url ||
              isInsideCodeBlock(editor, point) ||
              editor.read.readOnly() ||
              editor.read.view.isReadOnly() ||
              editor
                .getPort(LockPolicyPort)
                ?.isPathLocked(point.path, point.root)
            ) {
              return false;
            }
            if (
              sel?.kind === 'node' &&
              sel.mode === 'block' &&
              sel.paths.length === 1
            ) {
              const range = editor.read.ranges.get(
                sel.paths[0],
                undefined,
                sel.root ?? undefined
              );
              if (!range) return false;
              return (
                editor.tx((tx) => {
                  tx.setSelection({
                    ...range,
                    kind: 'text',
                    root: sel.root ?? undefined,
                  });
                  tx.text.insert(text);
                  tx.tags.add('paste');
                }) !== null
              );
            }
            if (sel?.kind !== 'text') return false;
            const leaf = editor.read.node(point.path, point.root);
            if (!leaf || !isTextNode(leaf)) return false;
            const collapsed = editor.read.selection.isCollapsed();
            if (collapsed && hasVetoedInlineMark(leaf)) return false;
            const literal =
              collapsed &&
              (isInsideLink(editor, point) ||
                /\[[^\]\n]*\]\([^)\n]*$/.test(
                  leaf.text.slice(0, point.offset)
                ));
            if (literal && trailingBreak) return false;
            const replace =
              editor
                .plugin({ key: 'link' })
                .state.get('keepSelectedTextOnPaste') === false;
            let handled = false;
            editor.tx((tx) => {
              if (literal) {
                tx.text.insert(text);
                handled = true;
              } else {
                const replacingBlocks =
                  !collapsed &&
                  replace &&
                  sel.anchor.path[0] !== sel.focus.path[0];
                if (replacingBlocks) {
                  const first = tx.nodes.blocks({ at: sel, root: sel.root })[0];
                  if (!first || !tx.schema.canInsert(first[0].type, 'link')) {
                    return;
                  }
                  tx.slice.delete();
                }
                handled = Boolean(
                  tx.plugin({ key: 'link' }).upsert({
                    url,
                    ...(replace || collapsed ? { text } : {}),
                  })
                );
                if (!handled && replacingBlocks) {
                  tx.text.insert(text);
                  handled = true;
                }
              }
              if (handled) {
                if (trailingBreak) tx.break.insert();
                tx.tags.add('paste');
              }
            });
            return handled;
          },
        };
      }

      const onBreak = variant === 'break';
      const pattern = onBreak
        ? /(?:^|\s)[([{<'"]*([^\s([{<'"]\S*)$/
        : /(?:^|\s)[([{<'"]*([^\s([{<'"]\S*)\s$/;
      const resolve = (
        editor: Editor,
        point: Point,
        token: string,
        leaf: Descendant | undefined | null
      ) => {
        if (
          isInsideCodeBlock(editor, point) ||
          isInsideLink(editor, point) ||
          !leaf ||
          !isTextNode(leaf) ||
          hasVetoedInlineMark(leaf)
        ) {
          return undefined;
        }
        const start = point.offset - token.length - (onBreak ? 0 : 1);
        if (start < 0 || point.offset > leaf.text.length) return undefined;
        const label = trimLinkTail(token);
        if (!label) return undefined;
        const url = resolveAutolinkUrl(editor, label);
        if (!url) return undefined;
        return {
          point,
          start,
          label,
          url,
          length: leaf.text.length,
          tail: leaf.text.slice(start + label.length, point.offset),
        };
      };
      const apply = (
        tx: Transaction,
        {
          point,
          start,
          label,
          url,
          length,
          tail,
        }: NonNullable<ReturnType<typeof resolve>>
      ) => {
        const { afterIdx, afterOffset } = insertInlineLinkInTx(
          tx,
          point,
          start,
          point.offset - start,
          length,
          label,
          url,
          tail
        );
        const next = {
          ...point,
          offset: afterOffset,
          path: [...point.path.slice(0, -1), afterIdx],
        };
        tx.setSelection({
          anchor: next,
          focus: next,
          kind: 'text',
          root: point.root,
        });
      };
      return {
        inline: true,
        match: pattern,
        ...(onBreak
          ? {
              on: 'break',
              target: 'insertBreak',
              resolve: ({
                editor,
                point,
                isCollapsed,
                getBlockStartText,
                getBlockEntry,
              }: InsertDataInputRuleReadContext) => {
                const token =
                  isCollapsed && pattern.exec(getBlockStartText())?.[1];
                if (!token) return undefined;
                return resolve(
                  editor,
                  point,
                  token,
                  getBlockEntry()?.[0].children[point.path.at(-1) ?? 0]
                );
              },
              apply: ({ tx, next }, match) => {
                apply(tx, match);
                next();
              },
            }
          : {}),
        run: (editor, m, point, ctx) => {
          const leaf =
            ctx?.getBlockEntry()?.[0].children[point.path.at(-1) ?? 0] ??
            editor.read.node(point.path, point.root);
          const match = resolve(editor, point, m[1], leaf);
          if (!match) return false;
          return (
            editor.tx((tx) => {
              apply(tx, match);
              if (onBreak) tx.break.insert();
            }) !== null
          );
        },
      };
    },
    markdown: (_opts?: Record<string, unknown>) => makeInlineLinkRule(),
  });
