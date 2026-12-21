import {
  definePlugin as _defineCorePlugin,
  isElementNode,
  type Editor,
  type Commit,
  type Path,
  type Selection as CoreSelection,
  type ElementNode,
  type Descendant,
  getNodeAtDoc,
  pathCompare,
  countWork,
  pathEquals,
  sameValue,
  getPluginLineage,
  type NodeKey,
  getPlainText,
} from '../../core';
import { ParagraphPlugin, HeadingPlugin } from '../basic';
import { setBlockProps, getSelectionRoot } from '../basic-styles/selection';
import {
  exitListOnBackwardDelete,
  prepareListReleases,
  applyListReleases,
} from './commands';
import { activateListHtml } from './html';
import {
  type BlockCorrection,
  lockedIndentTarget,
  indentSiblings,
} from './indent-commands';
import { num } from './indent-options';
import { handleIndentKey, BaseIndentPlugin } from './indent-plugin';
import { transferList } from './lib/listTransfer';
import {
  isSafeListOrdinal,
  normalizeElementListKind,
  isPlainListLevels,
  type ListType,
  type ResolvedListMarker,
  type DefaultListStyleScheme,
  readListLevelsObj,
  isCompatibleListLevelStyle,
  resolveDefaultListStyle,
  isCompatibleListLevelLabel,
} from './markers';
import { advanceListIndex, listMarkerCache, readListMarker } from './numbering';

/** Manage list indentation, numbering, and task state on blocks. */
export const BaseListPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    dependencies: [BaseIndentPlugin, ParagraphPlugin],
    schema: {
      elements: { list: {} },
      properties: {
        listStart: { kind: 'number', validate: isSafeListOrdinal },
        listRestart: { kind: 'number', validate: isSafeListOrdinal },
      },
    },
    corrections: [
      {
        correct: ({ node, path, tx, root }: BlockCorrection) => {
          if (!isElementNode(node)) return;
          const kind = normalizeElementListKind(node);
          const patch: Record<string, unknown> = {};
          if (
            node.checked !== undefined &&
            kind !== 'task' &&
            !tx.tags.has?.('list:preserve-props')
          ) {
            patch.checked = undefined;
          }
          if (
            node.listStyle !== undefined &&
            (!kind ||
              (kind === 'task' && node.listStyle !== 'no-strikethrough'))
          ) {
            patch.listStyle = undefined;
          }
          if (
            node.listLevels !== undefined &&
            (!kind || kind === 'task' || !isPlainListLevels(node.listLevels))
          ) {
            patch.listLevels = undefined;
          }
          if (Object.keys(patch).length) {
            tx.setNodeProps(
              path,
              patch,
              typeof root === 'string' ? root : undefined
            );
          }
        },
      },
    ],
    activate: ({ editor }) => activateListHtml(editor as Editor),
    afterPublish: ({ commit }) => {
      const change = commit as Commit;
      if (change?.docChanged) advanceListIndex(change);
    },
    commands: ({ editor }) => {
      const normalizeListTypeArg = (
        rawType?: string
      ): 'bulleted' | 'numbered' | 'task' =>
        rawType === 'task' || rawType === 'todo'
          ? 'task'
          : rawType === 'numbered' || rawType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      return {
        clear: () =>
          setBlockProps(editor, (block) =>
            block.listStyleType !== undefined ||
            block.listType !== undefined ||
            block.type === 'list'
              ? {
                  checked: undefined,
                  indent: undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  ...(block.type === 'list' ? { type: 'paragraph' } : {}),
                }
              : {}
          ),
        toggle: (opts?: {
          readonly type?: string;
          readonly at?: Path | CoreSelection;
        }) => {
          const listType = normalizeListTypeArg(opts?.type);
          let batchListId: string | undefined;
          const getBatchListId = (): string => {
            if (!batchListId) {
              const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
              batchListId = raw
                ? raw.slice(0, 10)
                : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            }
            return batchListId;
          };
          return setBlockProps(editor, (block) => {
            const curKind = normalizeElementListKind(block);
            if (curKind === listType) {
              return {
                checked: undefined,
                indent: undefined,
                listId: undefined,
                listLevels: undefined,
                listRestart: undefined,
                listStart: undefined,
                listStyle: undefined,
                listStyleType: undefined,
                listType: undefined,
                ...(block.type === 'list' ? { type: 'paragraph' } : {}),
              };
            }
            const existingListId =
              typeof block.listId === 'string' && block.listId.length > 0
                ? block.listId
                : getBatchListId();
            return {
              ...(listType === 'task'
                ? { checked: Boolean(block.checked) }
                : { checked: undefined }),
              indent:
                typeof block.indent === 'number' && block.indent > 0
                  ? block.indent
                  : 1,
              listId: existingListId,
              listType,
            };
          });
        },
        toggleList: (listType: ListType = 'disc') =>
          setBlockProps(editor, (block) =>
            block.type === 'list' && block.listType === listType
              ? {
                  checked: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  type: 'paragraph',
                }
              : {
                  indent: num(block.indent, 1),
                  listStyleType: listType,
                  listType,
                  type: 'list',
                }
          ),
        toggleTodo: () =>
          setBlockProps(editor, (block) => ({
            checked: !block.checked,
            listStyleType: 'todo',
            listType: 'todo',
            type: 'list',
          })),
      };
    },
    dom: {
      element: (el: ElementNode) => ({
        attrs: {
          ...(el.checked !== undefined
            ? { 'data-checked': String(Boolean(el.checked)) }
            : {}),
          'data-list-type':
            typeof el.listType === 'string' ? el.listType : 'disc',
        },
        tag: 'li',
      }),
    },
    key: 'list',

    read: ({ editor, store, state }) => {
      const computeMarkerForTarget = (
        at: unknown,
        root?: string
      ): ResolvedListMarker | undefined => {
        let targetEl: ElementNode | null = null;
        if (Array.isArray(at)) {
          const n = editor.read.node(at as Path, root);
          if (n && isElementNode(n)) targetEl = n;
        } else if (at && typeof at === 'object' && isElementNode(at)) {
          targetEl = at;
        }
        if (!targetEl) return undefined;
        const kind = normalizeElementListKind(targetEl);
        if (!kind) return undefined;

        const children = editor.read.children(root);
        if (!listMarkerCache.has(children)) {
          const commit = editor.read.lastCommit?.();
          if (commit?.after.children === children) advanceListIndex(commit);
        }
        const defaultLevelStyles = (
          (store ?? state) as
            | {
                get: () => { defaultLevelStyles?: DefaultListStyleScheme };
              }
            | undefined
        )?.get()?.defaultLevelStyles;
        return readListMarker(children, targetEl, defaultLevelStyles);
      };
      return {
        isActive: (opts?: { readonly type?: string }) => {
          const sel = editor.read.selection();
          const root = getSelectionRoot(sel);
          const blockPath =
            sel?.kind === 'text' && sel.anchor.path.length > 0
              ? sel.anchor.path.length > 1
                ? sel.anchor.path.slice(0, -1)
                : [sel.anchor.path[0]]
              : sel?.kind === 'node' && sel.paths.length > 0
                ? sel.paths[0]
                : [0];
          const block = editor.read.node(blockPath, root);
          if (!block || !isElementNode(block)) return false;
          const kind = normalizeElementListKind(block);
          if (!opts?.type) return Boolean(kind);
          const t = opts.type;
          if (t === 'task' || t === 'todo') return kind === 'task';
          if (t === 'bulleted' || t === 'disc') return kind === 'bulleted';
          if (t === 'numbered' || t === 'decimal') return kind === 'numbered';
          return (block.listStyleType ?? block.listType) === t;
        },
        marker: computeMarkerForTarget,
        ordinal: (at: unknown) => computeMarkerForTarget(at)?.ordinal,
      };
    },
    shortcuts: {
      Backspace: ({ editor }: { readonly editor: Editor }) =>
        exitListOnBackwardDelete(editor),
      'Mod+Enter': {
        keys: 'mod+enter',
        priority: 100,
        handler: ({ editor }: { readonly editor: Editor }) => {
          const sel = editor.read.selection();
          if (!sel || sel.kind !== 'text') return false;
          const { root } = sel;
          const blocks = editor.read.nodes.blocks({
            at: sel,
            mode: 'lowest',
            root,
          });
          const taskEntries = blocks.filter(
            (entry): entry is readonly [ElementNode, Path] =>
              isElementNode(entry[0]) &&
              normalizeElementListKind(entry[0]) === 'task'
          );
          if (taskEntries.length === 0) return false;
          const nextChecked = taskEntries.some(
            ([node]) => node.checked !== true
          );
          editor.tx((tx) => {
            for (const [, path] of taskEntries) {
              tx.setNodeProps(path, { checked: nextChecked }, root);
            }
          });
          return true;
        },
      },
      'Shift+Tab': ({ editor }: { editor: Editor }) =>
        handleIndentKey(editor, true),
      Tab: ({ editor }: { editor: Editor }) => handleIndentKey(editor, false),
    },
    update: (ctx) => {
      const tx = ctx.tx as import('../../core').Transaction;
      const isAncestorOrEqualPath = (ancestor: Path, target: Path): boolean => {
        if (ancestor.length > target.length) return false;
        for (let i = 0; i < ancestor.length; i += 1) {
          if (ancestor[i] !== target[i]) return false;
        }
        return true;
      };
      const isLowestBlockEl = (el: ElementNode): boolean => {
        if (tx.schema.isInline(el.type)) return false;
        if (tx.schema.isVoid(el.type)) return true;
        return !el.children.some(
          (child) => isElementNode(child) && !tx.schema.isInline(child.type)
        );
      };
      const collectLowestBlocksUnder = (
        node: Descendant,
        path: Path,
        out: Array<readonly [ElementNode, Path]>
      ): void => {
        if (!isElementNode(node) || tx.schema.isInline(node.type)) return;
        if (isLowestBlockEl(node)) {
          out.push([node, path]);
          return;
        }
        for (let i = 0; i < node.children.length; i += 1) {
          collectLowestBlocksUnder(node.children[i], [...path, i], out);
        }
      };
      const resolveListTargetBlocks = (
        atOrSel: unknown,
        root?: string
      ): Array<readonly [ElementNode, Path]> => {
        const out: Array<readonly [ElementNode, Path]> = [];
        const seen = new Set<string>();
        const pushUnique = (entry: readonly [ElementNode, Path]) => {
          const key = entry[1].join(',');
          if (seen.has(key)) return;
          seen.add(key);
          out.push(entry);
        };
        const collectFromPaths = (paths: readonly Path[]) => {
          const docVal = tx.getValue();
          for (const p of paths) {
            const node = getNodeAtDoc(docVal, p, root);
            if (!node) continue;
            const entries: Array<readonly [ElementNode, Path]> = [];
            collectLowestBlocksUnder(node, p, entries);
            for (const entry of entries) pushUnique(entry);
          }
        };
        if (Array.isArray(atOrSel)) {
          collectFromPaths([atOrSel as Path]);
          return out;
        }
        if (atOrSel && typeof atOrSel === 'object') {
          const selObj = atOrSel as CoreSelection;
          if (selObj.kind === 'node' && Array.isArray(selObj.paths)) {
            collectFromPaths(selObj.paths);
            return out;
          }
          if (selObj.kind === 'grid') {
            const gridPaths = (selObj as { readonly paths?: readonly Path[] })
              .paths;
            if (Array.isArray(gridPaths) && gridPaths.length > 0) {
              collectFromPaths(gridPaths);
              return out;
            }
            const minRow = Math.min(selObj.anchorCell[0], selObj.focusCell[0]);
            const maxRow = Math.max(selObj.anchorCell[0], selObj.focusCell[0]);
            const minCol = Math.min(selObj.anchorCell[1], selObj.focusCell[1]);
            const maxCol = Math.max(selObj.anchorCell[1], selObj.focusCell[1]);
            const rectPaths: Path[] = [];
            for (let r = minRow; r <= maxRow; r += 1) {
              for (let c = minCol; c <= maxCol; c += 1) {
                rectPaths.push([...selObj.tablePath, r, c]);
              }
            }
            collectFromPaths(rectPaths);
            return out;
          }
          if (selObj.kind === 'text' && selObj.anchor && selObj.focus) {
            const forward =
              pathCompare(selObj.anchor.path, selObj.focus.path) <= 0;
            const startPath = forward ? selObj.anchor.path : selObj.focus.path;
            const endPath = forward ? selObj.focus.path : selObj.anchor.path;
            const allLowest: Array<readonly [ElementNode, Path]> = [];
            const children = tx.children(root);
            for (let i = 0; i < children.length; i += 1) {
              collectLowestBlocksUnder(children[i], [i], allLowest);
            }
            for (const entry of allLowest) {
              const blockPath = entry[1];
              const afterStart =
                pathCompare(startPath, blockPath) <= 0 ||
                isAncestorOrEqualPath(blockPath, startPath);
              const beforeEnd =
                pathCompare(blockPath, endPath) <= 0 ||
                isAncestorOrEqualPath(blockPath, endPath);
              if (afterStart && beforeEnd) {
                pushUnique(entry);
              }
            }
            return out;
          }
        }
        const children = tx.children(root);
        for (let i = 0; i < children.length; i += 1) {
          const entries: Array<readonly [ElementNode, Path]> = [];
          collectLowestBlocksUnder(children[i], [i], entries);
          for (const entry of entries) pushUnique(entry);
        }
        return out;
      };
      const collectSameListTargets = (
        blocks: ReadonlyArray<readonly [Descendant, Path]>,
        root?: string
      ): Array<readonly [ElementNode, Path]> => {
        const targetIds = new Map<string, Set<string>>();
        const anonymousSeeds: Array<readonly [Path, string]> = [];
        const byPathKey = new Map<string, readonly [ElementNode, Path]>();
        for (const [node, path] of blocks) {
          if (!isElementNode(node)) continue;
          byPathKey.set(path.join(','), [node, path]);
          const kind = normalizeElementListKind(node);
          if (
            kind &&
            typeof node.listId === 'string' &&
            node.listId.length > 0
          ) {
            let set = targetIds.get(node.listId);
            if (!set) {
              set = new Set();
              targetIds.set(node.listId, set);
            }
            set.add(kind);
          } else if (kind) {
            anonymousSeeds.push([path, kind]);
          }
        }
        if (targetIds.size > 0) {
          const walk = (nodes: readonly Descendant[], prefix: Path): void => {
            for (let i = 0; i < nodes.length; i += 1) {
              const n = nodes[i];
              if (!isElementNode(n)) continue;
              const p = [...prefix, i];
              const kind = normalizeElementListKind(n);
              if (
                kind &&
                typeof n.listId === 'string' &&
                targetIds.get(n.listId)?.has(kind)
              ) {
                byPathKey.set(p.join(','), [n, p]);
              }
              if (n.children.length > 0) walk(n.children, p);
            }
          };
          walk(tx.children(root), []);
        }
        for (const [seedPath, seedKind] of anonymousSeeds) {
          const parentPath = seedPath.slice(0, -1);
          const seedIdx = seedPath.at(-1) ?? 0;
          const parent =
            parentPath.length === 0
              ? { children: tx.children(root) }
              : getNodeAtDoc(tx.getValue(), parentPath, root);
          const siblings =
            parent && 'children' in parent && Array.isArray(parent.children)
              ? (parent.children as readonly Descendant[])
              : [];
          const matchesAnon = (
            cand: Descendant | undefined
          ): cand is ElementNode =>
            Boolean(
              cand &&
              isElementNode(cand) &&
              normalizeElementListKind(cand) === seedKind &&
              !(typeof cand.listId === 'string' && cand.listId.length > 0)
            );
          for (let i = seedIdx - 1; i >= 0; i -= 1) {
            countWork('list.siblingWalk');
            const sib = siblings[i];
            if (!matchesAnon(sib)) break;
            const p = [...parentPath, i];
            byPathKey.set(p.join(','), [sib, p]);
          }
          for (let i = seedIdx + 1; i < siblings.length; i += 1) {
            countWork('list.siblingWalk');
            const sib = siblings[i];
            if (!matchesAnon(sib)) break;
            const p = [...parentPath, i];
            byPathKey.set(p.join(','), [sib, p]);
          }
        }
        return [...byPathKey.values()];
      };
      return {
        ordinal: (node: ElementNode) =>
          readListMarker(tx.children(), node)?.ordinal,
        clear: (options?: { at?: unknown; preserveProps?: boolean }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const blocks = resolveListTargetBlocks(options?.at ?? sel, root);
          for (const [node, path] of blocks) {
            if (lockedIndentTarget(node)) continue;
            const el = node;
            if (
              el.listStyleType !== undefined ||
              el.listType !== undefined ||
              el.type === 'list'
            ) {
              if (options?.preserveProps) {
                tx.tags.add('list:preserve-props');
              }
              tx.setNodeProps(
                path,
                {
                  ...(options?.preserveProps ? {} : { checked: undefined }),
                  indent: undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  ...(el.type === 'list' ? { type: 'paragraph' } : {}),
                },
                root
              );
            }
          }
          return true;
        },
        continue: (opts?: { readonly at?: unknown }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const blocks = resolveListTargetBlocks(
            opts?.at !== undefined ? opts.at : sel,
            root
          );
          let changed = false;
          for (const [node, path] of blocks) {
            if (!isElementNode(node)) continue;
            if (normalizeElementListKind(node) !== 'numbered') continue;
            const siblings = indentSiblings(tx, path, root);
            const idx = path.at(-1) ?? 0;
            for (let i = idx - 1; i >= 0; i--) {
              const prev = siblings[i];
              if (
                !isElementNode(prev) ||
                normalizeElementListKind(prev) !== 'numbered' ||
                prev.indent !== node.indent
              ) {
                continue;
              }
              if (prev.listId !== node.listId) {
                for (let j = idx; j < siblings.length; j++) {
                  const next = siblings[j];
                  if (
                    !isElementNode(next) ||
                    next.listId !== node.listId ||
                    !next.listType
                  ) {
                    break;
                  }
                  tx.setNodeProps(
                    [...path.slice(0, -1), j],
                    { listId: prev.listId },
                    root
                  );
                }
                changed = true;
              }
              break;
            }
            if (
              node.listRestart !== undefined ||
              node.listStart !== undefined
            ) {
              tx.setNodeProps(
                path,
                { listRestart: undefined, listStart: undefined },
                root
              );
              changed = true;
            }
          }
          return changed;
        },
        insert: (
          props?: {
            readonly checked?: boolean;
            readonly indent?: number;
            readonly type?: string;
            readonly [key: string]: unknown;
          },
          opts?: {
            readonly after?: Path;
            readonly at?: Path;
            readonly before?: Path;
            readonly replaceEmpty?: boolean;
            readonly root?: string;
            readonly select?: boolean;
          }
        ) => {
          const rawType = props?.type ?? 'bulleted';
          const listType =
            rawType === 'task' || rawType === 'todo'
              ? 'task'
              : rawType === 'numbered' || rawType === 'decimal'
                ? 'numbered'
                : 'bulleted';
          const newNode: ElementNode = {
            ...(listType === 'task'
              ? { checked: props?.checked ?? false }
              : {}),
            children: [{ text: '' }],
            indent: typeof props?.indent === 'number' ? props.indent : 1,
            listType,
            type: 'paragraph',
          };
          const root = opts?.root ?? getSelectionRoot(tx.selection());
          const path = tx.blocks.insert(newNode, {
            replaceEmpty: true,
            ...opts,
            root,
            reuse: false,
          });
          if (!Array.isArray(path)) return false;
          const siblings = indentSiblings(tx, path, root);
          const previous = siblings[(path.at(-1) ?? 0) - 1];
          const id =
            previous &&
            isElementNode(previous) &&
            previous.listType === listType
              ? previous.listId
              : crypto.randomUUID();
          if (id !== undefined) tx.setNodeProps(path, { listId: id }, root);
          return true;
        },
        restart: (opts?: {
          readonly at?: unknown;
          readonly start?: number;
        }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const startVal = opts?.start ?? 1;
          const blocks = resolveListTargetBlocks(
            opts?.at !== undefined ? opts.at : sel,
            root
          );
          let changed = false;
          for (const [node, path] of blocks) {
            if (!isElementNode(node)) continue;
            if (normalizeElementListKind(node) !== 'numbered') continue;
            if (
              (ctx.editor as Editor).kit.pluginsOrdered.some(({ handle }) =>
                handle.spec.contributions?.some((raw) => {
                  const contribution = raw as {
                    point?: { id: string };
                    value?: (node: ElementNode) => boolean;
                  };
                  return (
                    contribution.point?.id === 'content.non-writable' &&
                    contribution.value?.(node)
                  );
                })
              )
            ) {
              return false;
            }
            if (node.listRestart !== startVal) {
              tx.setNodeProps(path, { listRestart: startVal }, root);
              changed = true;
            }
          }
          return changed;
        },
        set: (props?: {
          readonly checked?: boolean;
          readonly indent?: number;
          readonly levels?: unknown;
          readonly style?: string | null;
          readonly type?: string;
          readonly [key: string]: unknown;
        }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const rawBlocks = resolveListTargetBlocks(props?.at ?? sel, root);
          const validLevels =
            props?.levels === null
              ? null
              : isPlainListLevels(props?.levels)
                ? props.levels
                : undefined;
          const applyLevels = validLevels !== undefined;
          const currentTargetsAreTask = rawBlocks.some(
            ([el]) =>
              isElementNode(el) && normalizeElementListKind(el) === 'task'
          );
          const targets =
            (!props?.at &&
              sel?.kind === 'text' &&
              pathEquals(sel.anchor.path, sel.focus.path) &&
              props?.style !== undefined) ||
            applyLevels ||
            props?.style === 'decimal-outline' ||
            ((props?.type === 'task' || currentTargetsAreTask) &&
              props?.style !== undefined)
              ? collectSameListTargets(rawBlocks, root)
              : rawBlocks;
          const defaultLevelStyles = (
            (ctx.store ?? ctx.state) as
              | {
                  get?: () => { defaultLevelStyles?: DefaultListStyleScheme };
                }
              | undefined
          )?.get?.()?.defaultLevelStyles;
          const freshListId = (): string => {
            const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
            return raw
              ? raw.slice(0, 10)
              : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
          };
          const splitIds = new Map<string, string>();
          const anonRunIds = new Map<string, string>();
          if (applyLevels && validLevels !== null && props?.type !== 'task') {
            const targetPathKeys = new Set<string>();
            const namedTargetIds = new Set<string>();
            const anonByParent = new Map<
              string,
              Array<readonly [number, string]>
            >();
            for (const [block, path] of targets) {
              if (lockedIndentTarget(block)) continue;
              const targetType =
                (props?.type as 'bulleted' | 'numbered' | 'task' | undefined) ??
                normalizeElementListKind(block);
              if (targetType !== 'bulleted' && targetType !== 'numbered') {
                continue;
              }
              const pathKey = path.join(',');
              targetPathKeys.add(pathKey);
              if (typeof block.listId === 'string' && block.listId.length > 0) {
                namedTargetIds.add(block.listId);
              } else {
                const parentKey = path.slice(0, -1).join(',');
                const list = anonByParent.get(parentKey) ?? [];
                list.push([path.at(-1) ?? 0, pathKey]);
                anonByParent.set(parentKey, list);
              }
            }
            if (namedTargetIds.size > 0) {
              const checkSplit = (
                nodes: readonly Descendant[],
                prefix: Path
              ): void => {
                for (let i = 0; i < nodes.length; i += 1) {
                  const n = nodes[i];
                  if (!isElementNode(n)) continue;
                  const p = [...prefix, i];
                  if (
                    typeof n.listId === 'string' &&
                    namedTargetIds.has(n.listId) &&
                    !targetPathKeys.has(p.join(',')) &&
                    !splitIds.has(n.listId)
                  ) {
                    splitIds.set(n.listId, freshListId());
                  }
                  if (n.children.length > 0) checkSplit(n.children, p);
                }
              };
              checkSplit(tx.children(root), []);
            }
            for (const entries of anonByParent.values()) {
              entries.sort((a, b) => a[0] - b[0]);
              let runId = '';
              let prevIndex = -2;
              for (const [idx, pathKey] of entries) {
                if (idx !== prevIndex + 1) runId = freshListId();
                anonRunIds.set(pathKey, runId);
                prevIndex = idx;
              }
            }
          }
          let changed = false;
          for (const [el, path] of targets) {
            if (
              (props?.type !== undefined || props?.indent !== undefined) &&
              !tx.schema.property(el.type, 'indent')
            ) {
              continue;
            }
            if (lockedIndentTarget(el)) continue;
            const patch: Record<string, unknown> = {};
            const pathKey = path.join(',');
            const currentKind = normalizeElementListKind(el);
            const effectiveType =
              (props?.type as 'bulleted' | 'numbered' | 'task' | undefined) ??
              currentKind;
            if (effectiveType === 'bulleted' || effectiveType === 'numbered') {
              if (typeof el.listId === 'string' && splitIds.has(el.listId)) {
                patch.listId = splitIds.get(el.listId);
              } else if (anonRunIds.has(pathKey)) {
                patch.listId = anonRunIds.get(pathKey);
              }
            }
            if (props?.type !== undefined) {
              patch.listType = props.type;
              if (typeof el.indent !== 'number' || el.indent <= 0) {
                patch.indent = 1;
              }
            }
            if (applyLevels) {
              if (
                effectiveType === 'bulleted' ||
                effectiveType === 'numbered'
              ) {
                patch.listLevels = validLevels ?? undefined;
              } else if (el.listLevels !== undefined) {
                patch.listLevels = undefined;
              }
            } else if (
              el.listLevels !== undefined &&
              (effectiveType === 'task' ||
                (props?.type !== undefined &&
                  currentKind !== undefined &&
                  effectiveType !== currentKind))
            ) {
              patch.listLevels = undefined;
            }
            if (props?.indent !== undefined) {
              patch.indent = props.indent;
            }
            const nextDepth = Math.max(
              1,
              typeof (patch.indent ?? el.indent) === 'number' &&
                ((patch.indent ?? el.indent) as number) > 0
                ? Math.floor((patch.indent ?? el.indent) as number)
                : 1
            );
            const nextLevels =
              'listLevels' in patch
                ? readListLevelsObj(patch.listLevels)
                : readListLevelsObj(el.listLevels);
            const nextLevelRule = nextLevels?.[String(nextDepth)];
            if (props?.style !== undefined) {
              if (effectiveType === 'task') {
                patch.listStyle =
                  props.style === 'no-strikethrough'
                    ? 'no-strikethrough'
                    : undefined;
              } else if (props.style === null) {
                patch.listStyle = undefined;
                patch.listStyleType = undefined;
              } else {
                const inheritedStyle =
                  effectiveType &&
                  isCompatibleListLevelStyle(
                    effectiveType,
                    nextLevelRule?.style
                  )
                    ? nextLevelRule?.style
                    : effectiveType
                      ? resolveDefaultListStyle(
                          effectiveType,
                          nextDepth,
                          defaultLevelStyles
                        )
                      : undefined;
                const hasLevelLabel = Boolean(
                  effectiveType &&
                  isCompatibleListLevelLabel(
                    effectiveType,
                    nextLevelRule?.label
                  )
                );
                const matchesDefault =
                  ((effectiveType === 'numbered' &&
                    props.style === 'decimal') ||
                    (effectiveType === 'bulleted' && props.style === 'disc')) &&
                  inheritedStyle === props.style &&
                  !hasLevelLabel;
                patch.listStyle = matchesDefault ? undefined : props.style;
              }
            } else if (
              props?.type === 'task' &&
              el.listStyle !== undefined &&
              el.listStyle !== 'no-strikethrough'
            ) {
              patch.listStyle = undefined;
            }
            if (props?.checked !== undefined) {
              patch.checked = props.checked;
            } else if (props?.type === 'task' && el.checked === undefined) {
              patch.checked = false;
            } else if (
              props?.type !== undefined &&
              props.type !== 'task' &&
              el.checked !== undefined
            ) {
              patch.checked = undefined;
            }
            if (
              Object.entries(patch).some(
                ([key, value]) => !sameValue(el[key], value)
              )
            ) {
              changed = true;
              tx.setNodeProps(path, patch, root);
            }
          }
          return changed;
        },
        toggle: (opts?: {
          readonly type?: string;
          readonly at?: Path | CoreSelection;
        }) => {
          const sel = tx.selection();
          const root =
            opts?.at && 'kind' in opts.at
              ? (getSelectionRoot(opts.at) ??
                (ctx.editor as Editor).read.view.root())
              : (getSelectionRoot(sel) ??
                (ctx.editor as Editor).read.view.root());
          const rawType = opts?.type ?? 'bulleted';
          const listType =
            rawType === 'task' || rawType === 'todo'
              ? 'task'
              : rawType === 'numbered' || rawType === 'decimal'
                ? 'numbered'
                : 'bulleted';
          const blocks = resolveListTargetBlocks(opts?.at ?? sel, root);
          const ed = ctx.editor as Editor;
          const releases = prepareListReleases(ed, tx, blocks, root);
          if (!releases) return false;
          let batchListId: string | undefined;
          const allocateBatchListId = (): string => {
            if (!batchListId) {
              const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
              batchListId = raw
                ? raw.slice(0, 10)
                : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            }
            return batchListId;
          };
          if (!opts?.at && blocks.length === 1) {
            const [node, path] = blocks[0];
            const current = normalizeElementListKind(node);
            const heading = ed?.kit.pluginsByKey.get('heading');
            const realHeading =
              heading &&
              getPluginLineage(heading.handle) ===
                getPluginLineage(HeadingPlugin);
            if (
              current &&
              current !== listType &&
              !(realHeading && node.type === 'heading')
            ) {
              const siblings = indentSiblings(tx, path, root);
              const at = path.at(-1) ?? 0;
              for (const dir of [-1, 1]) {
                for (
                  let i = at + dir;
                  i >= 0 && i < siblings.length;
                  i += dir
                ) {
                  const sib = siblings[i];
                  if (
                    !isElementNode(sib) ||
                    normalizeElementListKind(sib) !== current ||
                    sib.listId !== node.listId ||
                    sib.indent !== node.indent ||
                    (realHeading && sib.type === 'heading')
                  ) {
                    break;
                  }
                  const boundary = dir === 1 ? sib : siblings[i + 1];
                  if (
                    isElementNode(boundary) &&
                    (boundary.listRestart !== undefined ||
                      boundary.listStart !== undefined)
                  ) {
                    break;
                  }
                  blocks.push([sib, [...path.slice(0, -1), i]]);
                }
              }
            }
          }
          let converted = false;
          for (const [node, path] of blocks) {
            if (!tx.schema.property(node.type, 'indent')) continue;
            if (
              releases.some((r) => isAncestorOrEqualPath(r.container[1], path))
            ) {
              continue;
            }
            const curKind = normalizeElementListKind(node);
            if (curKind === listType) {
              tx.setNodeProps(
                path,
                {
                  checked: undefined,
                  indent:
                    num(node.indent) > 1 ? num(node.indent) - 1 : undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                },
                root
              );
            } else {
              let resolvedListId =
                typeof node.listId === 'string' && node.listId.length > 0
                  ? node.listId
                  : undefined;
              if (!resolvedListId) {
                const parentPath = path.slice(0, -1);
                const idx = path.at(-1) ?? 0;
                const parent =
                  parentPath.length === 0
                    ? { children: tx.children(root) }
                    : getNodeAtDoc(tx.getValue(), parentPath, root);
                const siblings =
                  parent &&
                  'children' in parent &&
                  Array.isArray(parent.children)
                    ? (parent.children as readonly Descendant[])
                    : [];
                for (const sibIdx of [idx - 1, idx + 1]) {
                  countWork('list.adopt');
                  const sib = siblings[sibIdx];
                  if (
                    sib &&
                    isElementNode(sib) &&
                    normalizeElementListKind(sib) === listType &&
                    typeof sib.listId === 'string' &&
                    sib.listId.length > 0
                  ) {
                    resolvedListId = sib.listId;
                    break;
                  }
                }
              }
              tx.setNodeProps(
                path,
                {
                  ...(listType === 'task'
                    ? { checked: Boolean(node.checked) }
                    : { checked: undefined }),
                  indent:
                    typeof node.indent === 'number' && node.indent > 0
                      ? node.indent + (curKind ? 0 : 1)
                      : 1,
                  listId: resolvedListId ?? allocateBatchListId(),
                  listType,
                },
                root
              );
            }
            converted = true;
          }
          applyListReleases(tx, releases, listType, allocateBatchListId, root);
          return converted || releases.length > 0;
        },
        upsert: (
          props?: {
            readonly checked?: boolean;
            readonly indent?: number;
            readonly listType?:
              | 'bulleted'
              | 'numbered'
              | 'task'
              | (string & {});
            readonly type?: 'bulleted' | 'numbered' | 'task' | (string & {});
            readonly [key: string]: unknown;
          },
          opts?: {
            readonly after?: Path;
            readonly at?: Path;
            readonly before?: Path;
            readonly replaceEmpty?: boolean;
            readonly root?: string;
            readonly select?: boolean;
          }
        ) => {
          const rawType = props?.type ?? props?.listType ?? 'bulleted';
          const listType =
            rawType === 'task' || rawType === 'todo'
              ? 'task'
              : rawType === 'numbered' || rawType === 'decimal'
                ? 'numbered'
                : 'bulleted';
          const newNode: ElementNode = {
            ...(listType === 'task'
              ? { checked: props?.checked ?? false }
              : {}),
            children: [{ text: '' }],
            indent:
              typeof props?.indent === 'number' && props.indent > 0
                ? props.indent
                : 1,
            listType,
            type: 'paragraph',
          };
          const currentBlock =
            !opts?.after && !opts?.before && !opts?.at
              ? tx.nodes.block()
              : undefined;
          const inserted = tx.blocks.insert(newNode, {
            ...(currentBlock ? { after: currentBlock[1] } : {}),
            replaceEmpty: true,
            ...opts,
          });
          return inserted !== false && inserted !== undefined;
        },
      };
    },
  }).extend(() => ({
    readMiddleware: ({ around }) => [
      around('transfer.nodes', ({ editor, input, next }) => {
        const keys = next() as NodeKey[];
        const result = new Set<NodeKey>();
        const root =
          input?.root ??
          editor.read.view.root() ??
          editor.read.selection()?.root;
        for (const key of keys) {
          result.add(String(key));
          const path = editor.read.nodes.path(key, root);
          if (!path) continue;
          const node = editor.read.node(path, root);
          if (!node || !isElementNode(node) || !node.listType) continue;
          const siblings = editor.read.nodes.children(path.slice(0, -1), root);
          for (
            let index = (path.at(-1) ?? 0) + 1;
            index < siblings.length;
            index++
          ) {
            const child = siblings[index];
            if (
              !isElementNode(child) ||
              num(child.indent) <= num(node.indent, 1)
            ) {
              break;
            }
            const childKey = editor.read.key(child, root);
            if (childKey) result.add(String(childKey));
          }
        }
        return [...result];
      }),
    ],
    commands: ({ around }) => [
      around(
        'transfer.copy',
        ({ editor, input, next }) =>
          transferList(editor, input, 'copy', next) ?? next()
      ),
      around(
        'transfer.move',
        ({ editor, input, next }) =>
          transferList(editor, input, 'move', next) ?? next()
      ),
      around('delete', ({ editor: cmdEditor, next, input }) => {
        if (input?.direction === 'forward') return next();
        if (exitListOnBackwardDelete(cmdEditor)) {
          return true;
        }
        return next();
      }),
      around('insertBreak', ({ editor: cmdEditor, next }) => {
        const selBefore = cmdEditor.read.selection();
        if (
          selBefore?.kind === 'text' &&
          selBefore.anchor.offset === 0 &&
          selBefore.focus.offset === 0 &&
          pathEquals(selBefore.anchor.path, selBefore.focus.path)
        ) {
          const node = cmdEditor.read.node(
            selBefore.anchor.path.slice(0, -1),
            selBefore.root
          );
          if (
            node &&
            isElementNode(node) &&
            normalizeElementListKind(node) &&
            getPlainText([node]) === ''
          ) {
            return cmdEditor.plugin(BaseIndentPlugin).update.decrease();
          }
        }
        return next();
      }),
    ],
  }));
