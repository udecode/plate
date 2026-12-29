import {
  childrenGet,
  type ElementNode,
  isElementNode,
  nodesSet,
  type Path,
  pathEquals,
  pluginOptions,
  type Point,
  pointsStart,
  selectionGet,
  textDeleteAt,
} from '../../core';
import { num } from '../../html/list-shared';
import { prepareListReleases, applyListReleases } from './commands';
import {
  lockedIndentTarget,
  indentTargetTypes,
  indentSiblings,
} from './indent-commands';
import { readListMarker } from './numbering';

function listPrefixRule(
  listType: 'bulleted' | 'numbered' | 'task',
  pattern: RegExp,
  options?: Record<string, unknown>
): import('../../core/public-types').BaseInputRule {
  return {
    ...options,
    target: 'insertText',
    trigger: [' ', '\u00A0'],
    resolve: (context) => {
      const entry = context.getBlockEntry();
      const prefix = context.getBlockStartText();
      if (
        !entry ||
        !pattern.test(prefix) ||
        !selectionGet(context.editor) ||
        context.point.offset !== prefix.length
      ) {
        return undefined;
      }
      const selection = selectionGet(context.editor);
      if (
        selection?.kind !== 'text' ||
        !pathEquals(selection.anchor.path, selection.focus.path) ||
        selection.anchor.offset !== selection.focus.offset
      ) {
        return undefined;
      }
      if (
        listType === 'numbered' &&
        !Number.isSafeInteger(Number.parseInt(prefix, 10))
      ) {
        return undefined;
      }
      return { entry, prefix, point: context.point };
    },
    apply: (
      { tx, editor, decline },
      {
        entry,
        prefix,
        point,
      }: { entry: readonly [ElementNode, Path]; prefix: string; point: Point }
    ) => {
      const root = tx.selection()?.root ?? point.root ?? editor.state.root;
      const [node, path] = entry;
      if (lockedIndentTarget(node)) {
        decline();
        return;
      }
      const releases = prepareListReleases(editor, tx, [entry], root);
      if (
        !releases ||
        (!releases.length &&
          !indentTargetTypes(
            pluginOptions<Record<string, unknown>>(editor, 'list') ?? {}
          ).includes(node.type))
      ) {
        decline();
        return;
      }
      const at = releases[0]?.container[1] ?? path;
      const siblings = indentSiblings(tx, at, root);
      const start =
        listType === 'numbered' ? Number.parseInt(prefix, 10) : undefined;
      const level =
        releases[0]?.depth ??
        Math.max(1, num(node.indent) + (node.listType ? 0 : 1));
      let { listId } = node;
      let levels = node.listLevels;
      let joined = !!node.listType;
      const index = at.at(-1) ?? 0;
      for (let i = index - 1; i >= 0 && !joined; i--) {
        const previous = siblings[i];
        if (!isElementNode(previous)) break;
        if (!previous.listType) {
          if (start === undefined || previous.children.some(isElementNode)) {
            break;
          }
          continue;
        }
        if (
          previous.listType !== listType ||
          num(previous.indent, 1) !== level
        ) {
          break;
        }
        if (
          i === index - 1 ||
          (start !== undefined &&
            readListMarker(childrenGet(editor, root), previous)?.ordinal ===
              start - 1)
        ) {
          ({ listId } = previous);
          levels = previous.listLevels;
          joined = true;
        }
        break;
      }
      if (!joined) listId = crypto.randomUUID();
      textDeleteAt(tx, { offset: 0, path: point.path }, prefix.length, root);
      applyListReleases(
        tx,
        releases,
        listType,
        () => (typeof listId === 'string' ? listId : crypto.randomUUID()),
        root
      );
      nodesSet(
        tx,
        {
          listId,
          listType,
          indent: level,
          listLevels: levels,
          listStart: start,
          checked: listType === 'task' ? /^\[x/i.test(prefix) : undefined,
        },
        { at, root }
      );
      const caret = pointsStart(tx, at, root);
      if (caret) {
        tx.setSelection({
          kind: 'text',
          anchor: caret,
          focus: caret,
          ...(root ? { root } : {}),
        });
      }
    },
  };
}
/** Markdown input rule for bulleted items. */
export const BulletedListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (options?: Record<string, unknown>) =>
      listPrefixRule(
        'bulleted',
        options?.variant === '*'
          ? /^\*$/
          : options?.variant === '-'
            ? /^-$/
            : /^[-*+]$/,
        options
      ),
  });
/** Markdown input rule for numbered items. */
export const OrderedListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (options?: Record<string, unknown>) =>
      listPrefixRule('numbered', /^\d+\.$/, options),
  });
/** Markdown input rule for task items. */
export const TaskListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (options?: Record<string, unknown>) =>
      listPrefixRule('task', /^\[[ xX]?\]$/, options),
  });
