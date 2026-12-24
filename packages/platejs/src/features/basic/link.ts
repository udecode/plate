import {
  AuthoredPolicyPort,
  type Descendant,
  definePlugin,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  pluginNodeType,
  type Point,
  type Range,
  type Selection,
  type StateStore,
  type TextNode,
  type Transaction,
  rangeEdges,
  rangeIsCollapsed,
  nodesBlocks,
  nodesGet,
  nodesRemove,
  rangesGet,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { hasSameLeafMarks } from '../../core/clone';
import { getRawSession } from '../../core/commit-pipeline';
import { inputStages } from '../../core/input-stages';
import type { FeatureStage } from '../../dom/input/features';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
  runBlockUpdate,
} from './block-utils';
import {
  findInlineLinkEndExit,
  insertTextExitingInlineLink,
} from './link-input';
import { extractSingleUrlMatchingHtml, tryPasteSingleUrl } from './link-paste';
import {
  admitLinkUrl,
  DEFAULT_LINK_ALLOWED_SCHEMES,
  parseLinkDraftUrl,
  resolveLinkAllowedSchemes,
} from './link-url';

/** Options for unwrapping an inline hyperlink. */
export interface LinkUnwrapOptions {
  readonly at?: Path | Point | Selection;
  readonly root?: string;
  readonly split?: boolean;
}

/** Options for inserting or updating an inline hyperlink. */
export interface LinkUpsertOptions {
  readonly at?: Path | Point | Selection;
  readonly target?: string | null;
  readonly text?: string;
  readonly url: string;
}

interface LinkSessionConfig {
  readonly options?: Record<string, unknown>;
  readonly state?: StateStore<Record<string, unknown>>;
}

const LINK_SESSION_CONFIGS =
  /*#__PURE__*/
  new WeakMap<object, LinkSessionConfig>();

const resolveLinkSessionConfig = (
  editor: Editor
): LinkSessionConfig | undefined => {
  const existing = LINK_SESSION_CONFIGS.get(getRawSession(editor));
  if (existing) return existing;
  const entry = editor.kit?.pluginsByKey?.get('link');
  if (!entry) return undefined;
  const resolved = editor._resolvePlugin?.('link', entry.handle);
  if (!resolved) return undefined;
  return {
    options: resolved.options as Record<string, unknown> | undefined,
    state: resolved.state as unknown as StateStore<Record<string, unknown>>,
  };
};

/** Reads the active link plugin configuration state/options for `editor` without bag lookups. */
export function readLinkPluginStateValue<T = unknown>(
  editor: Editor,
  key: string
): T | undefined {
  const cfg = resolveLinkSessionConfig(editor);
  if (cfg?.state) {
    const val = cfg.state.get(key);
    if (val !== undefined) return val as T;
  }
  const entry = editor.kit.pluginsByKey.get('link');
  const initial = entry?.options?.initialState as
    | Readonly<Record<string, unknown>>
    | undefined;
  if (initial && key in initial) return initial[key] as T;
  if (entry?.options && key in entry.options) {
    return entry.options[key] as T;
  }
  return undefined;
}

const resolveEditorLinkAllowedSchemes = (editor: Editor): readonly string[] => {
  const cfg = resolveLinkSessionConfig(editor);
  const entry = editor.kit.pluginsByKey.get('link');
  return resolveLinkAllowedSchemes(cfg?.state, cfg?.options ?? entry?.options);
};

/** Computes sanitized DOM anchor attributes for a link element on `editor`. */
export function linkGetAttributes(
  editor: Editor,
  link: Readonly<Record<string, unknown>>
): Readonly<{
  href?: string;
  rel?: string;
  target?: string;
  title?: string;
  [key: string]: unknown;
}> {
  const allowedSchemes = resolveEditorLinkAllowedSchemes(editor);
  const href =
    typeof link.url === 'string'
      ? (admitLinkUrl(link.url, allowedSchemes) ?? undefined)
      : undefined;
  const target =
    typeof link.target === 'string' && link.target.length > 0
      ? link.target
      : undefined;
  const attrs = readLinkPluginStateValue(editor, 'defaultLinkAttributes');
  const defaults =
    attrs && typeof attrs === 'object'
      ? Object.fromEntries(
          Object.entries(attrs as Record<string, unknown>).filter(
            ([key]) => key !== 'href'
          )
        )
      : {};
  return {
    ...defaults,
    ...(href ? { href } : {}),
    ...(target ? { rel: 'noopener noreferrer', target } : {}),
    ...(typeof link.title === 'string' ? { title: link.title } : {}),
  };
}

/** Parses and validates a raw link draft string against `editor`'s allowed URL schemes. */
export function linkParseDraft(
  editor: Editor,
  rawInput: string
): ReturnType<typeof parseLinkDraftUrl> {
  return parseLinkDraftUrl(rawInput, resolveEditorLinkAllowedSchemes(editor));
}

/** Unwraps inline link elements covering the target or current selection on `target`. */
export function linkUnwrap(
  target: Editor | Transaction,
  opts?: LinkUnwrapOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const at = opts?.at ?? tx.selection();
    if (!at) return false;
    const root =
      opts?.root ??
      ('root' in at ? at.root : undefined) ??
      tx.selection()?.root ??
      undefined;
    const range = rangesGet(tx, at, undefined, root);
    return !!range && editLinkRange(tx, range, root, { split: opts?.split });
  });
}

function upsertLinkInTx(
  tx: Transaction,
  editor: Editor,
  options: LinkUpsertOptions
): boolean | undefined {
  const allowedSchemes = resolveEditorLinkAllowedSchemes(editor);
  const { at, target, text, url: rawUrl } = options;
  const hasTarget = 'target' in options;
  const normalizedTarget = target ?? undefined;
  const curSel = tx.selection();
  const targetLoc = at ?? curSel;
  if (!targetLoc) return undefined;
  const locRoot =
    typeof targetLoc === 'object' &&
    !Array.isArray(targetLoc) &&
    'root' in targetLoc &&
    typeof targetLoc.root === 'string'
      ? targetLoc.root
      : curSel?.root;

  const findLinkAncestor = (
    path: Path
  ): readonly [ElementNode, Path] | null => {
    for (let len = path.length; len >= 1; len -= 1) {
      const candidate = path.slice(0, len);
      const node = nodesGet(tx, candidate, locRoot)?.[0];
      if (node && isElementNode(node) && node.type === 'link') {
        return [node, candidate];
      }
    }
    return null;
  };

  const findExistingLink = (): readonly [ElementNode, Path] | null => {
    if (Array.isArray(targetLoc)) {
      const direct = nodesGet(tx, targetLoc, locRoot)?.[0];
      if (direct && isElementNode(direct) && direct.type === 'link') {
        return [direct, targetLoc];
      }
      return findLinkAncestor(targetLoc);
    }
    if ('path' in targetLoc && Array.isArray(targetLoc.path)) {
      return findLinkAncestor(targetLoc.path);
    }
    if ('anchor' in targetLoc && targetLoc.anchor) {
      const anchorLink = findLinkAncestor(targetLoc.anchor.path);
      if (!anchorLink) return null;
      if ('focus' in targetLoc && targetLoc.focus) {
        const focusLink = findLinkAncestor(targetLoc.focus.path);
        if (!focusLink || !pathEquals(anchorLink[1], focusLink[1])) {
          return null;
        }
      }
      return anchorLink;
    }
    return null;
  };

  const existing = findExistingLink();
  if (existing) {
    const [linkNode, linkPath] = existing;
    const nextUrl =
      rawUrl === linkNode.url
        ? linkNode.url
        : admitLinkUrl(rawUrl, allowedSchemes);
    if (!nextUrl) return undefined;

    const patch: Record<string, unknown> = {};
    let changed = false;
    if (nextUrl !== linkNode.url) {
      patch.url = nextUrl;
      changed = true;
    }
    if (hasTarget && normalizedTarget !== linkNode.target) {
      patch.target = normalizedTarget;
      changed = true;
    }
    if (Object.keys(patch).length > 0) {
      nodesSet(tx, patch, { at: linkPath, root: locRoot });
    }

    if (text !== undefined) {
      const nextText = text.length === 0 ? nextUrl : text;
      const currentText = getPlainText([linkNode]);
      if (nextText !== currentText) {
        const firstLeaf = linkNode.children.find(isTextNode);
        const inheritedMarks: Record<string, unknown> = {};
        if (firstLeaf) {
          for (const [k, v] of Object.entries(firstLeaf)) {
            if (k !== 'text' && v !== undefined) inheritedMarks[k] = v;
          }
        }
        const normSelRoot = curSel?.root === 'main' ? undefined : curSel?.root;
        const normLocRoot = locRoot === 'main' ? undefined : locRoot;
        const isWithinLinkPath = (path: Path): boolean =>
          path.length >= linkPath.length &&
          linkPath.every((v, i) => path[i] === v);
        const selWasInsideLink =
          curSel?.kind === 'text' &&
          normSelRoot === normLocRoot &&
          isWithinLinkPath(curSel.anchor.path) &&
          isWithinLinkPath(curSel.focus.path);
        if (linkNode.children.length > 0) {
          nodesReplaceChildren(tx, [], {
            at: linkPath,
            count: linkNode.children.length,
            index: 0,
            root: locRoot,
          });
        }
        nodesInsert(tx, [{ ...inheritedMarks, text: nextText }], {
          at: [...linkPath, 0],
          root: locRoot,
        });
        changed = true;
        if (at === undefined || selWasInsideLink) {
          const endPt: Point = {
            offset: nextText.length,
            path: [...linkPath, 0],
            ...(locRoot !== undefined ? { root: locRoot } : {}),
          };
          tx.setSelection({
            anchor: endPt,
            focus: endPt,
            kind: 'text',
            ...(locRoot !== undefined ? { root: locRoot } : {}),
          });
        }
      }
    }
    return changed || undefined;
  }

  const safe = admitLinkUrl(rawUrl, allowedSchemes);
  if (!safe) return undefined;
  const nextText = text !== undefined && text.length > 0 ? text : undefined;

  const range = rangesGet(tx, targetLoc, undefined, locRoot);
  if (!range) return undefined;
  if (!rangeIsCollapsed(range)) {
    return (
      editLinkRange(tx, range, locRoot, {
        select: at === undefined,
        target: normalizedTarget,
        text: nextText,
        url: safe,
      }) || undefined
    );
  }
  const insertPoint: Point = range.anchor;
  const parent = nodesGet(tx, insertPoint.path.slice(0, -1), locRoot)?.[0];
  if (!isElementNode(parent) || !tx.schema.canInsert(parent.type, 'link')) {
    return undefined;
  }

  const leaf = nodesGet(tx, insertPoint.path, locRoot)?.[0];
  if (!leaf || !isTextNode(leaf)) return undefined;

  const inheritedMarks: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(leaf)) {
    if (k !== 'text' && v !== undefined) inheritedMarks[k] = v;
  }
  const linkText = nextText ?? safe;
  const linkElement: LinkElement = {
    children: [{ ...inheritedMarks, text: linkText }],
    ...(normalizedTarget !== undefined ? { target: normalizedTarget } : {}),
    type: 'link',
    url: safe,
  };
  const parentPath = insertPoint.path.slice(0, -1);
  const leafIdx = insertPoint.path.at(-1) ?? 0;
  const linkIdx = leafIdx + 1;
  if (insertPoint.offset === 0) {
    nodesInsert(tx, [{ text: '' }, linkElement], {
      at: [...parentPath, leafIdx],
      root: locRoot,
    });
  } else if (insertPoint.offset >= leaf.text.length) {
    nodesInsert(tx, [linkElement, { text: '' }], {
      at: [...parentPath, leafIdx + 1],
      root: locRoot,
    });
  } else {
    tx.splitLeaf(insertPoint.path, insertPoint.offset, locRoot);
    nodesInsert(tx, [linkElement], {
      at: [...parentPath, leafIdx + 1],
      root: locRoot,
    });
  }
  const nextPt: Point = {
    offset: linkText.length,
    path: [...parentPath, linkIdx, 0],
    ...(locRoot !== undefined ? { root: locRoot } : {}),
  };
  if (at === undefined) {
    tx.setSelection({
      anchor: nextPt,
      focus: nextPt,
      kind: 'text',
      ...(locRoot !== undefined ? { root: locRoot } : {}),
    });
  }
  return true;
}

/** Inserts a new inline hyperlink or updates an existing hyperlink on `target`. */
export function linkUpsert(
  target: Editor | Transaction,
  options: LinkUpsertOptions
): boolean | undefined {
  if (isTransactionTarget(target)) {
    return upsertLinkInTx(target, resolveEditorFromTarget(target), options);
  }
  if (target.state.readOnly) return undefined;
  let result: boolean | undefined;
  let hadSteps = false;
  const committed = target.tx((tx) => {
    result = upsertLinkInTx(tx, target, options);
    hadSteps = tx.steps.length > 0;
  });
  if (committed !== null) return result;
  return hadSteps ? undefined : result;
}

/** Inline element node representing a hyperlink with URL and target. */
export interface LinkElement extends ElementNode {
  readonly target?: string;
  readonly type: 'link';
  readonly url: string;
}

const hasAuthoredDeleteMark = (node: Descendant): boolean => {
  const marks = (node as { readonly authored?: unknown }).authored;
  if (
    Array.isArray(marks) &&
    marks.some(
      (m) =>
        Boolean(m && typeof m === 'object') &&
        (m as { readonly kind?: unknown }).kind === 'delete'
    )
  ) {
    return true;
  }
  if (isElementNode(node)) {
    return node.children.some(hasAuthoredDeleteMark);
  }
  return false;
};

const isEmptyLinkNode = (node: ElementNode): boolean =>
  node.children.every((child) => isTextNode(child) && child.text === '');

const isPathWithinPrefix = (path: Path, prefix: Path): boolean =>
  path.length >= prefix.length && prefix.every((seg, i) => path[i] === seg);

function editLinkRange(
  tx: Transaction,
  range: Range,
  root: string | undefined,
  options:
    | { select: boolean; target?: string; text?: string; url: string }
    | { split?: boolean }
) {
  const [start, end] = rangeEdges(range);
  const expanded = !rangeIsCollapsed(range);
  const blocks = nodesBlocks(tx, { at: { ...range, kind: 'text' }, root });
  const wrapping = 'url' in options;
  let changed = false;
  for (const [block, path] of blocks) {
    if (wrapping && !tx.schema.canInsert(block.type, 'link')) continue;
    const first = isPathWithinPrefix(start.path, path)
      ? start.path[path.length]
      : 0;
    const last = isPathWithinPrefix(end.path, path)
      ? end.path[path.length]
      : block.children.length - 1;
    const before: Descendant[] = [];
    const selected: TextNode[] = [];
    const after: Descendant[] = [];
    let touchedLink = false;
    let blocked = false;
    for (let i = first; i <= last; i++) {
      const child = block.children[i];
      const link = isElementNode(child) && child.type === 'link' ? child : null;
      if (!link && !isTextNode(child)) {
        blocked = true;
        break;
      }
      const prefix: TextNode[] = [];
      const suffix: TextNode[] = [];
      const leaves = link?.children ?? [child];
      const whole = !wrapping && link && (!options.split || !expanded);
      for (let j = 0; j < leaves.length; j++) {
        const leaf = leaves[j];
        if (!isTextNode(leaf)) {
          blocked = true;
          break;
        }
        const leafPath = link ? [...path, i, j] : [...path, i];
        const from = whole
          ? 0
          : pathEquals(leafPath, start.path)
            ? start.offset
            : pathCompare(leafPath, start.path) < 0
              ? leaf.text.length
              : 0;
        const to = whole
          ? leaf.text.length
          : pathEquals(leafPath, end.path)
            ? end.offset
            : pathCompare(leafPath, end.path) > 0
              ? 0
              : leaf.text.length;
        if (from) prefix.push({ ...leaf, text: leaf.text.slice(0, from) });
        if (to > from) {
          if (link) touchedLink = true;
          const part = leaf.text.slice(from, to);
          const previous = selected.at(-1);
          if (previous && hasSameLeafMarks(previous, leaf)) {
            selected[selected.length - 1] = {
              ...previous,
              text: previous.text + part,
            };
          } else selected.push({ ...leaf, text: part });
        }
        if (to < leaf.text.length) {
          suffix.push({ ...leaf, text: leaf.text.slice(to) });
        }
      }
      if (prefix.length) {
        before.push(...(link ? [{ ...link, children: prefix }] : prefix));
      }
      if (suffix.length) {
        if (link && prefix.length) {
          const { id: _id, ...rest } = link;
          after.push({ ...rest, children: suffix });
        } else after.push(...(link ? [{ ...link, children: suffix }] : suffix));
      }
    }
    if (blocked || !selected.length || (!wrapping && !touchedLink)) continue;
    const replacement: Descendant[] = [...before];
    if (wrapping) {
      const children =
        options.text && blocks.length === 1
          ? [{ ...selected[0], text: options.text }]
          : selected;
      replacement.push({
        children,
        type: 'link',
        url: options.url,
        ...(options.target ? { target: options.target } : {}),
      });
    } else replacement.push(...selected);
    replacement.push(...after);
    const nodes: Descendant[] = [];
    let linkIndex = first;
    for (const child of replacement) {
      const prev = nodes.at(-1) ?? block.children[first - 1];
      if (isElementNode(child)) {
        if (!isTextNode(prev)) nodes.push({ text: '' });
        if (wrapping && child === replacement[before.length]) {
          linkIndex = first + nodes.length;
        }
      }
      nodes.push(child);
    }
    if (isElementNode(nodes.at(-1)) && !isTextNode(block.children[last + 1])) {
      nodes.push({ text: '' });
    }
    nodesReplaceChildren(tx, [], {
      at: path,
      count: last - first + 1,
      index: first,
      root,
    });
    nodesInsert(tx, nodes, { at: [...path, first], root });
    if (!wrapping) {
      for (
        let index = first + nodes.length;
        index >= Math.max(1, first);
        index--
      ) {
        const right = nodesGet(tx, [...path, index], root)?.[0];
        const left = nodesGet(tx, [...path, index - 1], root)?.[0];
        if (right && left && hasSameLeafMarks(left, right)) {
          tx.joinNodes([...path, index], root);
        }
      }
    }
    if (wrapping && options.select && blocks.length === 1) {
      const inserted = rangesGet(tx, [...path, linkIndex], undefined, root);
      if (inserted) tx.setSelection({ ...inserted, kind: 'text', root });
    }
    changed = true;
  }
  return changed;
}

/** Headless plugin providing inline hyperlinks, paste rules, and URL sanitization. */
const BaseLinkPluginDef =
  /*#__PURE__*/
  definePlugin({
    __nodeType:
      /*#__PURE__*/
      pluginNodeType<LinkElement>(),
    activate: ({ editor, options, state }) => {
      const ed = editor as Editor;
      LINK_SESSION_CONFIGS.set(getRawSession(ed), {
        options: options as Record<string, unknown> | undefined,
        state: state as StateStore<Record<string, unknown>>,
      });
    },
    api: ({ editor, options, state }) => {
      LINK_SESSION_CONFIGS.set(getRawSession(editor), {
        options,
        state: state as unknown as StateStore<Record<string, unknown>>,
      });
      return {
        getAttributes: (link: Readonly<Record<string, unknown>>) =>
          linkGetAttributes(editor, link),
        parseDraft: (rawInput: string) => linkParseDraft(editor, rawInput),
      };
    },
    commands: ({ editor, options, state }) => ({
      setLinkUrl: (path: Path, url: string) => {
        const safe = admitLinkUrl(
          url,
          resolveLinkAllowedSchemes(state, options)
        );
        return (
          Boolean(safe) &&
          editor.tx((tx) => {
            nodesSet(tx, { url: safe }, { at: path });
          }) !== null
        );
      },
    }),
    corrections: [
      {
        correct: ({
          editor,
          node,
          path,
          root,
          tx,
        }: {
          readonly editor: Editor;
          readonly node: Descendant;
          readonly path: Path;
          readonly root?: string;
          readonly tx: Transaction;
        }) => {
          if (!isElementNode(node) || node.type !== 'link') return;
          if (
            !isEmptyLinkNode(node) ||
            (
              editor.kit.pluginsByKey.get('link')?.options?.rules as
                | { readonly normalize?: { readonly removeEmpty?: boolean } }
                | undefined
            )?.normalize?.removeEmpty === false ||
            (
              editor.kit.pluginsByKey.get('link')?.handle.spec.rules as
                | { readonly normalize?: { readonly removeEmpty?: boolean } }
                | undefined
            )?.normalize?.removeEmpty === false
          ) {
            return;
          }
          if (tx.tags.has?.('historic') || tx.tags.has?.('collaboration')) {
            return;
          }
          const authoredPort = editor.getPort(AuthoredPolicyPort);
          const isSuggesting = authoredPort?.getMode() === 'suggesting';
          if (isSuggesting && hasAuthoredDeleteMark(node)) return;

          if (path.length < 2) return;
          const parentPath = path.slice(0, -1);
          const idx = path.at(-1);
          if (idx === undefined) return;
          const parentNode = nodesGet(tx, parentPath, root)?.[0];
          if (!parentNode || !isElementNode(parentNode)) return;

          const normRoot = root === 'main' ? undefined : root;
          const prevSel = tx.selection();
          const selNormRoot =
            prevSel?.root === 'main' ? undefined : prevSel?.root;
          const selInsideLink =
            prevSel?.kind === 'text' &&
            selNormRoot === normRoot &&
            (isPathWithinPrefix(prevSel.anchor.path, path) ||
              isPathWithinPrefix(prevSel.focus.path, path));

          let fallbackPoint: Point | null = null;
          if (selInsideLink) {
            const prevSib = idx > 0 ? parentNode.children[idx - 1] : undefined;
            const nextSib = parentNode.children[idx + 1];
            if (prevSib && isTextNode(prevSib)) {
              fallbackPoint = {
                offset: prevSib.text.length,
                path: [...parentPath, idx - 1],
                ...(normRoot !== undefined ? { root: normRoot } : {}),
              };
            } else if (nextSib && isTextNode(nextSib)) {
              fallbackPoint = {
                offset: 0,
                path: [...parentPath, idx],
                ...(normRoot !== undefined ? { root: normRoot } : {}),
              };
            }
          }

          nodesRemove(tx, {
            at: path,
            ...(normRoot !== undefined ? { root: normRoot } : {}),
          });

          if (selInsideLink && fallbackPoint && tx.selection() === null) {
            tx.setSelection({
              anchor: fallbackPoint,
              focus: fallbackPoint,
              kind: 'text',
              ...(normRoot !== undefined ? { root: normRoot } : {}),
            });
          }
        },
      },
    ],
    dom: {
      element: (el) => {
        const safe = typeof el.url === 'string' ? admitLinkUrl(el.url) : null;
        return {
          attrs: {
            'data-semantic-link': 'true',
            ...(safe ? { href: safe } : {}),
          },
          tag: 'a',
        };
      },
    },
    initialState: () => ({
      allowedSchemes: DEFAULT_LINK_ALLOWED_SCHEMES,
    }),
    key: 'link',
    node: { inline: true, type: 'link' },
    slots:
      /*#__PURE__*/
      inputStages<FeatureStage>(
        { feature: 'findInlineLinkEndExit', intent: findInlineLinkEndExit },
        {
          feature: 'insertTextExitingInlineLink',
          intent: insertTextExitingInlineLink,
        },
        {
          feature: 'extractSingleUrlMatchingHtml',
          intent: extractSingleUrlMatchingHtml,
        },
        { feature: 'tryPasteSingleUrl', intent: tryPasteSingleUrl }
      ),
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      const editor = ctx.editor as Editor;
      if (ctx.store || ctx.options) {
        LINK_SESSION_CONFIGS.set(getRawSession(editor), {
          options: ctx.options as Record<string, unknown> | undefined,
          state: ctx.store as StateStore<Record<string, unknown>> | undefined,
        });
      }
      return {
        unwrap: (opts?: LinkUnwrapOptions): boolean => linkUnwrap(tx, opts),
        upsert: (options: LinkUpsertOptions): boolean | undefined =>
          linkUpsert(tx, options),
      };
    },
  });

/** Headless plugin providing inline hyperlinks, paste rules, and URL sanitization. */
export const LinkPlugin =
  /*#__PURE__*/
  BaseLinkPluginDef.extend(() => ({
    commands: ({ around }) => [
      around('insertText', ({ editor, input, next, tx }) => {
        const sel = tx.selection();
        if (!input?.text || sel?.kind !== 'text' || !rangeIsCollapsed(sel)) {
          return next();
        }
        const caret = insertTextExitingInlineLink(tx, sel.focus, input.text, {
          commitCollapsedSelection: (transaction, point) =>
            transaction.setSelection({ ...sel, anchor: point, focus: point }),
          editor,
          isSchemaInline: editor.kit.schema.isInline,
          root: sel.root,
        });
        return caret ? true : next();
      }),
    ],
  }));
