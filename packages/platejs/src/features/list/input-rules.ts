import {
  createBlockInputRule,
  editorOf,
  type InputRule,
  isElementNode,
  pluginOptions,
  point,
  select,
  setProps,
  valueOf,
} from '../../core';
import { num } from '../../html/engine/list';
import {
  indentTargetTypes,
  lockedIndentTarget,
  resolveIndentSiblings,
} from './indent-commands';
import { readListMarker } from './numbering';

function listPrefixRule(
  listType: 'bulleted' | 'numbered' | 'task',
  pattern: RegExp
): InputRule {
  return createBlockInputRule({
    match: new RegExp(`${pattern.source}[ \\u00A0]`),
    pluginKey: 'list',
    run: ({ block, match, tx }) => {
      const prefix = match[0].trimEnd();
      if (lockedIndentTarget(block.node)) return false;
      const editor = editorOf(tx);
      const allowed = indentTargetTypes(pluginOptions(editor, 'list') ?? {});
      if (!allowed.includes(block.node.type)) return false;
      const start =
        listType === 'numbered' ? Number.parseInt(prefix, 10) : undefined;
      if (listType === 'numbered' && !Number.isSafeInteger(start)) return false;

      const level = Math.max(
        1,
        num(block.node.indent) + (block.node.listType ? 0 : 1)
      );
      const { index, siblings } = resolveIndentSiblings(tx, block);
      let listId =
        typeof block.node.listId === 'string' ? block.node.listId : undefined;
      let levels = block.node.listLevels;
      let joined = Boolean(block.node.listType);
      for (let i = index - 1; i >= 0 && !joined; i -= 1) {
        const previous = siblings[i]?.node;
        if (!previous) break;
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
            readListMarker(valueOf(tx).children, previous)?.ordinal ===
              start - 1)
        ) {
          listId =
            typeof previous.listId === 'string' ? previous.listId : undefined;
          levels = previous.listLevels;
          joined = true;
        }
        break;
      }
      if (!joined) {
        listId = globalThis.crypto?.randomUUID?.() ?? `l_${Date.now()}`;
      }

      setProps(tx, block.key, {
        checked: listType === 'task' ? /^\[x/i.test(prefix) : null,
        indent: level,
        listId: listId ?? null,
        listLevels: levels ?? null,
        listStart: start ?? null,
        listType,
      });
      select(tx, point(block.start, block.root));
      return true;
    },
  });
}

/** Markdown input rule for bulleted items. */
export const BulletedListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (options?: Record<string, unknown>): InputRule =>
      listPrefixRule(
        'bulleted',
        options?.variant === '*'
          ? /\*/
          : options?.variant === '-'
            ? /-/
            : /[-*+]/
      ),
  });

/** Markdown input rule for numbered items. */
export const OrderedListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_options?: Record<string, unknown>): InputRule =>
      listPrefixRule('numbered', /\d+\./),
  });

/** Markdown input rule for task items. */
export const TaskListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_options?: Record<string, unknown>): InputRule =>
      listPrefixRule('task', /\[[ xX]?\]/),
  });
