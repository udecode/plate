import {
  AuthoredPolicyPort,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type Path,
  type Point,
  type TextNode,
  type Transaction,
  breakInsert,
  nodeGet,
  nodesBlocks,
  nodesGet,
  nodesWrap,
  pointsStart,
  rangesGet,
  selectionGet,
  selectionIsCollapsed,
  sliceDelete,
  textDelete,
  textDeleteAt,
  textInsert,
  textInsertAt,
  valueGet,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import {
  defineInputRule,
  escapeRegExpLiteral,
  hasVetoedInlineMark,
  isInsideCodeBlock,
  isInsideLink,
  makeInlineMarkRule,
  selectCaret,
} from '../../core/input-rule-builders';
import type {
  BaseInputRule,
  InsertDataInputRuleReadContext,
  ScriptValue,
} from '../../core/public-types';
import { optRoot, parentAndIndex } from '../../core/tx-utils';
import { getLinkHref } from '../../interchange/link-url';
import { sanitizeInterchangeUrl } from '../../interchange/policy';
import {
  getHeadingNodeType,
  headingCanSetLevel,
  headingSetLevel,
} from './heading';
import { linkUpsert, readLinkPluginStateValue } from './link';

function canReplaceAt(editor: Editor, path: Path, root?: string) {
  if (path.length > 1) {
    const parent = nodeGet(editor, path.slice(0, -1), root);
    return (
      parent &&
      isElementNode(parent) &&
      !editor.state.schema.nodes.get(parent.type)?.contentPrefix?.[
        path.at(-1) ?? 0
      ]
    );
  }
  return (
    (root && root !== 'main') ||
    !editor.state.schema.rootConstraint?.prefix[path[0]]
  );
}

function makeBlockPrefixRule(
  match: RegExp,
  getProps: (m: RegExpMatchArray) => Readonly<Record<string, unknown>>
): BaseInputRule {
  return {
    match,
    run: (editor, m, point) => {
      const full = m[0];
      const start = full ? point.offset - full.length : -1;
      if (
        isInsideCodeBlock(editor, point) ||
        point.path.length < 2 ||
        start < 0
      ) {
        return false;
      }
      const blockPath = point.path.slice(0, -1);
      const props = getProps(m);
      const current = nodeGet(editor, blockPath, point.root);
      if (!current || !isElementNode(current)) return false;
      const isHeading = props.type === 'heading';
      const headingType = getHeadingNodeType(editor);
      if (
        isHeading &&
        (current.type === 'summary' || current.type === headingType)
      ) {
        if (current.level === props.level) return false;
      } else if (!canReplaceAt(editor, blockPath, point.root)) {
        return false;
      }
      if (isHeading && !headingCanSetLevel(editor, Number(props.level ?? 1))) {
        return false;
      }
      let applied = true;
      const committed = editor.tx((tx) => {
        textDeleteAt(
          tx,
          { offset: start, path: point.path },
          full.length,
          point.root
        );
        if (props.type === 'blockquote') {
          applied = Boolean(
            nodesWrap(
              tx,
              { children: [], type: 'blockquote' },
              { at: blockPath, ...optRoot(point.root) }
            )
          );
          if (applied) {
            selectCaret(tx, {
              offset: 0,
              path: [...blockPath, 0, 0],
              ...optRoot(point.root),
            });
          }
          return;
        }
        if (isHeading) {
          headingSetLevel(tx, Number(props.level ?? 1), {
            at: blockPath,
            root: point.root,
          });
        } else {
          nodesSet(tx, props, { at: blockPath, root: point.root });
        }
        selectCaret(tx, {
          offset: start,
          path: point.path,
          ...optRoot(point.root),
        });
      });
      return committed !== null && applied;
    },
  };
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
        ctx?.getBlockEntry()?.[0] ?? nodeGet(editor, path, point.root);
      const end = point.path.at(-1) ?? -1;
      const last =
        parent && isElementNode(parent) ? parent.children[end] : null;
      if (!parent || !isElementNode(parent) || !last || !isTextNode(last)) {
        return false;
      }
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
        allowedSchemes: readLinkPluginStateValue<readonly string[]>(
          editor,
          'allowedSchemes'
        ),
      });
      const start = parent.children[first];
      if (!url || !isTextNode(start)) return false;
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
          nodesReplaceChildren(tx, [], {
            at: path,
            count: end - first + 1,
            index: first,
            root: point.root,
          });
          nodesInsert(
            tx,
            [
              { ...start, text: start.text.slice(0, match.index) },
              { children, type: 'link', url },
              { ...last, text: last.text.slice(point.offset) },
            ],
            { at: [...path, first], root: point.root }
          );
          selectCaret(tx, { ...point, offset: 0, path: [...path, first + 2] });
        }) !== null
      );
    },
  };
}

function trimLinkTail(token: string) {
  const balance = [0, 0, 0, 0];
  for (const ch of token) {
    const o = '([{<'.indexOf(ch);
    const c = ')]}>'.indexOf(ch);
    if (o !== -1) balance[o] += 1;
    if (c !== -1) balance[c] -= 1;
  }
  let end = token.length;
  while (end) {
    const ch = token[end - 1];
    const c = ')]}>'.indexOf(ch);
    if (c !== -1 && balance[c] < 0) balance[c] += 1;
    else if (!'.,;:!?"\''.includes(ch)) break;
    end -= 1;
  }
  return token.slice(0, end);
}

const md = <F>(markdown: F) => Object.freeze({ markdown });
const MARK_COMBOS: Record<string, readonly [RegExp, Record<string, true>]> = {
  boldItalicUnderline: [
    /___\*\*\*([^*]+)\*\*\*___$/,
    { bold: true, italic: true, underline: true },
  ],
  boldUnderline: [/__\*\*([^*]+)\*\*__$/, { bold: true, underline: true }],
  italicUnderline: [/__\*([^*]+)\*__$/, { italic: true, underline: true }],
};

/** Markdown input rule builders for applying bold marks. */
export const BoldRules =
  /*#__PURE__*/
  md((opts?: { readonly variant?: '*' | '_' }) =>
    makeInlineMarkRule(
      opts?.variant === '_' ? /__([^_]+)__$/ : /\*\*([^*]+)\*\*$/,
      { bold: true },
      opts?.variant === '_' ? { noIntrawordOpener: true } : undefined
    )
  );
/** Markdown input rule builders for applying italic marks. */
export const ItalicRules =
  /*#__PURE__*/
  md((opts?: { readonly variant?: '*' | '_' }) =>
    makeInlineMarkRule(
      opts?.variant === '_' ? /_([^_]+)_$/ : /\*([^*]+)\*$/,
      { italic: true },
      opts?.variant === '_' ? { noIntrawordOpener: true } : undefined
    )
  );
/** Markdown input rule builders for applying inline code marks. */
export const CodeRules =
  /*#__PURE__*/
  md((opts?: Pick<BaseInputRule, 'enabled'>) => ({
    ...makeInlineMarkRule(/`([^`]+)`$/, { code: true }),
    ...opts,
  }));
/** Markdown input rule builders for applying strikethrough marks. */
export const StrikethroughRules =
  /*#__PURE__*/
  md(() => makeInlineMarkRule(/~~([^~]+)~~$/, { strikethrough: true }));
/** Markdown input rule builders for applying text highlight marks. */
export const HighlightRules =
  /*#__PURE__*/
  md((_opts?: { readonly variant?: string }) =>
    makeInlineMarkRule(/[=]=([^=]+)==$/, { highlight: true })
  );
/** Markdown input rule builders for applying subscript and superscript marks. */
export const ScriptRules =
  /*#__PURE__*/
  md((opts?: { readonly value?: ScriptValue }) =>
    makeInlineMarkRule(
      opts?.value === 'sup'
        ? /(?<![^a-zA-Z0-9)\s])\^([a-zA-Z0-9]+[+-]?)\^$/
        : /(?<![^a-zA-Z0-9)\s])~([a-zA-Z0-9]+[+-]?)~$/,
      { script: opts?.value === 'sup' ? 'sup' : 'sub' }
    )
  );
/** Markdown input rule builders for combined bold-italic marks. */
export const MarkComboRules =
  /*#__PURE__*/
  md((opts?: { readonly variant?: string }) => {
    const [re, marks] = MARK_COMBOS[opts?.variant ?? ''] ?? [
      /\*\*\*([^*]+)\*\*\*$/,
      { bold: true, italic: true },
    ];
    return makeInlineMarkRule(re, marks);
  });
/** Markdown input rule builders converting leading hash prefixes into headings. */
export const HeadingRules =
  /*#__PURE__*/
  md((_opts?: Record<string, unknown>) =>
    makeBlockPrefixRule(/^(#{1,6})\s$/, (m) => ({
      level: Math.min(6, Math.max(1, m[1]?.length ?? 1)),
      type: 'heading',
    }))
  );
/** Markdown input rule builders converting leading quote prefixes into blockquotes. */
export const BlockquoteRules =
  /*#__PURE__*/
  md((_opts?: Record<string, unknown>): BaseInputRule =>
    makeBlockPrefixRule(/^>\s$/, () => ({ type: 'blockquote' }))
  );
/** Markdown input rule builders converting divider tokens into horizontal rules. */
export const HorizontalRuleRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>): BaseInputRule => ({
      inline: true,
      match: /^(?:---|—-|___ |\*\*\* )$/,
      run: (editor, m, point, ctx) => {
        const full = m[0];
        if (
          !full ||
          isInsideCodeBlock(editor, point) ||
          point.path.length < 2
        ) {
          return false;
        }
        const blockPath = point.path.slice(0, -1);
        const [parentPath, blockIdx] = parentAndIndex(blockPath);
        const schemaRootDefault = (
          EDITOR_INTERNALS.get(editor)?.getSchemaConfig?.()?.root as
            | {
                readonly default?: {
                  readonly properties?: { readonly locked?: boolean };
                  readonly type: string;
                };
              }
            | undefined
        )?.default;
        const fallback =
          editor.state.schema.rootConstraint?.remainderDefault ??
          schemaRootDefault;
        const variant = full.startsWith('—') ? '-' : full[0];
        const block =
          ctx?.getBlockEntry()?.[0] ?? nodeGet(editor, blockPath, point.root);
        if (
          (!parentPath.length &&
            fallback &&
            (fallback.properties?.locked ||
              editor.state.schema.getElementBehavior(fallback.type)
                .readOnly)) ||
          (Array.isArray(_opts?.variants) &&
            !_opts.variants.includes(variant)) ||
          !block ||
          !isElementNode(block) ||
          block.type === 'summary' ||
          !block.children.every(isTextNode) ||
          block.children.map((leaf) => leaf.text).join('') !== full ||
          !canReplaceAt(editor, blockPath, point.root)
        ) {
          return false;
        }
        return (
          editor.tx((tx) => {
            const suggesting =
              editor.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting';
            if (suggesting) {
              nodesReplaceChildren(tx, [], {
                at: parentPath,
                count: 1,
                index: blockIdx,
                root: point.root,
              });
            } else {
              for (let i = block.children.length - 1; i >= 0; i--) {
                const leaf = block.children[i];
                if (isTextNode(leaf)) {
                  textDeleteAt(
                    tx,
                    { offset: 0, path: [...blockPath, i] },
                    leaf.text.length,
                    point.root
                  );
                }
              }
              nodesSet(
                tx,
                { type: 'horizontalRule' },
                { at: blockPath, root: point.root }
              );
            }
            const parent = parentPath.length
              ? nodesGet(tx, parentPath, point.root)?.[0]
              : undefined;
            const type =
              parent && isElementNode(parent)
                ? tx.schema.createDefaultChild(parent).type
                : (tx.schema.rootConstraint?.remainderDefault?.type ??
                  fallback?.type);
            const following = tx.schema.create(type ?? 'paragraph');
            nodesInsert(
              tx,
              suggesting
                ? [tx.schema.create('horizontalRule'), following]
                : [following],
              { at: [...parentPath, blockIdx + 1], root: point.root }
            );
            const nextPoint = pointsStart(
              tx,
              [...parentPath, blockIdx + (suggesting ? 2 : 1)],
              point.root
            );
            if (nextPoint) selectCaret(tx, nextPoint, point.root);
          }) !== null
        );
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
        const full = m[0];
        const safeUrl = sanitizeInterchangeUrl(m[2] ?? '');
        const start = full ? point.offset - full.length : -1;
        if (
          isInsideCodeBlock(editor, point) ||
          !full ||
          !safeUrl ||
          point.path.length < 2 ||
          start < 0
        ) {
          return false;
        }
        return (
          editor.tx((tx) => {
            textDeleteAt(
              tx,
              { offset: start, path: point.path },
              full.length,
              point.root
            );
            nodesSet(
              tx,
              { alt: m[1] ?? '', type: 'image', url: safeUrl },
              { at: point.path.slice(0, -1), root: point.root }
            );
          }) !== null
        );
      },
    }),
    markdown: (opts?: Record<string, unknown>) => {
      const normalizeLanguage =
        typeof opts?.normalizeLanguage === 'function'
          ? (opts.normalizeLanguage as (lang: string) => string | undefined)
          : undefined;
      const escaped = escapeRegExpLiteral(
        typeof opts?.fence === 'string' ? opts.fence : '```'
      );
      const pattern = new RegExp(`^${escaped}([a-z0-9_+#.-]*)$`, 'i');
      const matchFence = (value: string) => {
        const match = pattern.exec(value);
        if (!match) return undefined;
        const lang =
          match[1] &&
          (normalizeLanguage ? normalizeLanguage(match[1]) : match[1])?.trim();
        return { type: 'codeBlock', ...(lang ? { language: lang } : {}) };
      };
      const isPlainPara = (b: Descendant | null | undefined) =>
        Boolean(
          b &&
          isElementNode(b) &&
          b.type === 'paragraph' &&
          b.children.every(isTextNode)
        );
      if (opts?.on === 'break') {
        return defineInputRule({
          apply: ({ tx }, match) => {
            textDelete(tx, { at: match.range });
            nodesSet(tx, match.props, {
              at: match.path,
              root: match.range.root,
            });
          },
          priority: 100,
          resolve: (ctx) => {
            const block = ctx.getBlockEntry();
            const props =
              block && isPlainPara(block[0])
                ? matchFence(ctx.getBlockStartText())
                : undefined;
            return block &&
              props &&
              ctx.editor.state.schema.canInsert('root', 'codeBlock')
              ? { path: block[1], props, range: ctx.getBlockStartRange() }
              : undefined;
          },
          target: 'insertBreak',
        });
      }
      const rule = makeBlockPrefixRule(
        opts?.on === 'match'
          ? new RegExp(`^${escaped}$`)
          : new RegExp(`${pattern.source.slice(0, -1)}\\s$`, 'i'),
        (m) => matchFence(m[0].trimEnd()) ?? { type: 'codeBlock' }
      );
      return {
        ...rule,
        priority: 100,
        run(editor: Editor, m: RegExpMatchArray, point: Point) {
          if (
            !isPlainPara(nodeGet(editor, point.path.slice(0, -1), point.root))
          ) {
            return false;
          }
          if (point.root) {
            for (const node of valueGet(editor).children) {
              for (const [slot, root] of Object.entries(
                node.childRoots ?? {}
              )) {
                if (
                  root === point.root &&
                  editor.state.schema.findForbiddenContentRootType?.(
                    node.type,
                    slot,
                    [{ children: [{ text: '' }], type: 'codeBlock' }]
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
      const resolveUrl = (editor: Editor, token: string) => {
        if (customIsUrl && !customIsUrl(token)) return undefined;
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
        const custom = readLinkPluginStateValue<
          (
            value: string,
            fallback: (value: string) => string | undefined
          ) => string | undefined
        >(editor, 'parseUrl');
        return getLinkHref(custom ? custom(token, parse) : parse(token), {
          allowedSchemes: readLinkPluginStateValue<readonly string[]>(
            editor,
            'allowedSchemes'
          ),
        });
      };

      if (variant === 'paste') {
        return {
          match: /^(\S+)(\r\n?|\n)?$/,
          on: 'paste',
          run: (editor, m, point) => {
            const sel = selectionGet(editor);
            const [, text, trailingBreak] = m;
            if (
              trailingBreak &&
              (sel?.kind !== 'text' || !selectionIsCollapsed(editor))
            ) {
              return false;
            }
            const url = resolveUrl(editor, text);
            if (
              !url ||
              isInsideCodeBlock(editor, point) ||
              editor.state.readOnly ||
              editor.state.readOnly ||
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
              const range = rangesGet(
                editor,
                sel.paths[0],
                undefined,
                sel.root ?? undefined
              );
              return Boolean(
                range &&
                editor.tx((tx) => {
                  tx.setSelection({
                    ...range,
                    kind: 'text',
                    root: sel.root ?? undefined,
                  });
                  textInsert(tx, text);
                  tx.tags.add('paste');
                })
              );
            }
            if (sel?.kind !== 'text') return false;
            const leaf = nodeGet(editor, point.path, point.root);
            const collapsed = selectionIsCollapsed(editor);
            if (
              !leaf ||
              !isTextNode(leaf) ||
              (collapsed && hasVetoedInlineMark(leaf))
            ) {
              return false;
            }
            const literal =
              collapsed &&
              (isInsideLink(editor, point) ||
                /\[[^\]\n]*\]\([^)\n]*$/.test(
                  leaf.text.slice(0, point.offset)
                ));
            if (literal && trailingBreak) return false;
            const replace =
              readLinkPluginStateValue<boolean>(
                editor,
                'keepSelectedTextOnPaste'
              ) === false;
            let handled = false;
            editor.tx((tx) => {
              if (literal) {
                textInsert(tx, text);
                handled = true;
              } else {
                const replacingBlocks =
                  !collapsed &&
                  replace &&
                  sel.anchor.path[0] !== sel.focus.path[0];
                if (replacingBlocks) {
                  const first = nodesBlocks(tx, { at: sel, root: sel.root })[0];
                  if (!first || !tx.schema.canInsert(first[0].type, 'link')) {
                    return;
                  }
                  sliceDelete(tx);
                }
                handled = Boolean(
                  linkUpsert(tx, {
                    url,
                    ...(replace || collapsed ? { text } : {}),
                  })
                );
                if (!handled && replacingBlocks) {
                  textInsert(tx, text);
                  handled = true;
                }
              }
              if (handled) {
                if (trailingBreak) breakInsert(tx);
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
        const label =
          start >= 0 && point.offset <= leaf.text.length
            ? trimLinkTail(token)
            : '';
        const url = label ? resolveUrl(editor, label) : undefined;
        return url
          ? {
              label,
              length: leaf.text.length,
              point,
              start,
              tail: leaf.text.slice(start + label.length, point.offset),
              url,
            }
          : undefined;
      };
      const apply = (
        tx: Transaction,
        {
          label,
          length,
          point,
          start,
          tail,
          url,
        }: NonNullable<ReturnType<typeof resolve>>
      ) => {
        const { offset, path, root } = point;
        const [parent, index] = parentAndIndex(path);
        const link = { children: [{ text: label }], type: 'link', url };
        textDeleteAt(tx, { offset: start, path }, offset - start, root);
        if (offset === length) {
          nodesInsert(tx, [link, { text: tail }], {
            at: [...parent, index + 1],
            root,
          });
        } else if (start > 0) {
          tx.splitLeaf(path, start, root);
          if (tail) {
            textInsertAt(
              tx,
              { offset: 0, path: [...parent, index + 1] },
              tail,
              root
            );
          }
          nodesInsert(tx, [link], { at: [...parent, index + 1], root });
        } else {
          if (tail) textInsertAt(tx, { offset: 0, path }, tail, root);
          nodesInsert(tx, [{ text: '' }, link], {
            at: [...parent, index],
            root,
          });
        }
        selectCaret(tx, {
          ...point,
          offset: tail.length,
          path: [...parent, index + 2],
        });
      };
      return {
        inline: true,
        match: pattern,
        ...(onBreak
          ? {
              apply: ({ next, tx }, match) => {
                apply(tx, match);
                next();
              },
              on: 'break',
              resolve: ({
                editor,
                getBlockEntry,
                getBlockStartText,
                isCollapsed,
                point,
              }: InsertDataInputRuleReadContext) => {
                const token =
                  isCollapsed && pattern.exec(getBlockStartText())?.[1];
                return token
                  ? resolve(
                      editor,
                      point,
                      token,
                      getBlockEntry()?.[0].children[point.path.at(-1) ?? 0]
                    )
                  : undefined;
              },
              target: 'insertBreak',
            }
          : {}),
        run: (editor, m, point, ctx) => {
          const leaf =
            ctx?.getBlockEntry()?.[0].children[point.path.at(-1) ?? 0] ??
            nodeGet(editor, point.path, point.root);
          const match = resolve(editor, point, m[1], leaf);
          return Boolean(
            match &&
            editor.tx((tx) => {
              apply(tx, match);
              if (onBreak) breakInsert(tx);
            })
          );
        },
      };
    },
    markdown: (_opts?: Record<string, unknown>) => makeInlineLinkRule(),
  });
