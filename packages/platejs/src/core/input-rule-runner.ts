import { getSurfaceRuntime, pendingInputCommits } from './commit-pipeline';
import type { Editor } from './editor-types';
import type { PluginInputRule } from './facets';
import { isFunction, isString } from './plugin-utils';
import { getNodeAtDoc } from './steps';
import type { Transaction } from './tx-types';
import { isTextNode, type Point, type TextSelection } from './types';

export interface InputRuleRunner {
  readonly apply: (
    editor: Editor,
    rules: readonly PluginInputRule[],
    point: Point,
    root: string | undefined,
    trigger: 'beforeInsert' | 'break' | 'insert' | 'paste',
    text: string
  ) => boolean;
  readonly blocksWitness: (
    rules: readonly PluginInputRule[],
    data: string
  ) => boolean;
  readonly flushPending: (commit: import('./types').Commit) => void;
  readonly runSurface: (
    editor: Editor,
    rules: readonly PluginInputRule[],
    targetSel: TextSelection,
    curSel: TextSelection | null,
    root: string | undefined,
    text: string | null,
    force: boolean,
    runTx: (fn: (tx: Transaction) => void) => boolean,
    onBreak: (tx: Transaction) => void,
    onText: (tx: Transaction, val: string) => void
  ) => boolean | null;
}

const matches = (trigger: unknown, data: string | null, force = false) =>
  data === null ||
  force ||
  trigger === undefined ||
  trigger instanceof RegExp ||
  (isString(trigger)
    ? trigger === data
    : Array.isArray(trigger) && trigger.includes(data));

export const INPUT_RULE_RUNNER: InputRuleRunner = {
  apply(editor, rules, point, root, trigger, text) {
    if (!rules.length) return false;
    const leaf = getNodeAtDoc(editor['~state'].doc, point.path, root);
    if (!isTextNode(leaf)) return false;
    const src =
      trigger === 'insert' || trigger === 'break'
        ? leaf.text.slice(0, point.offset)
        : text;
    for (const r of rules) {
      if (r.match && r.run && (r.on ?? 'insert') === trigger) {
        const m = src.match(r.match);
        if (m && r.run(editor, m, point)) return true;
      }
    }
    return false;
  },
  blocksWitness(rules, data) {
    return rules.some((r) =>
      r.match
        ? (r.on ?? 'insert') !== 'break' && r.on !== 'paste'
        : r.target === 'insertText' && matches(r.trigger, data)
    );
  },
  flushPending(commit) {
    if (!commit.tags.includes('paste')) return;
    for (const st of commit.steps) {
      const cb = pendingInputCommits.get(st);
      if (cb) {
        pendingInputCommits.delete(st);
        cb(commit);
      }
    }
  },
  runSurface(
    editor,
    rules,
    targetSel,
    curSel,
    root,
    text,
    force,
    runTx,
    onBreak,
    onText
  ) {
    const isBreak = text === null;
    const targetName = isBreak ? 'insertBreak' : 'insertText';
    if (
      !rules.some(
        ({ target, trigger }) =>
          target === targetName && matches(trigger, text, force)
      )
    ) {
      return null;
    }
    const builtin = editor.state.plugins.builtinCommands?.get(targetName);
    const dispatchFn = (rules.find((r: any) => isFunction(r.dispatch)) as any)
      ?.dispatch;
    if (!builtin && !dispatchFn) return null;
    return runTx((tx) => {
      if (
        force ||
        !curSel ||
        curSel.anchor.offset !== curSel.focus.offset ||
        curSel.anchor.path.length !== curSel.focus.path.length ||
        curSel.anchor.path.some((v, i) => v !== curSel.focus.path[i]) ||
        targetSel.focus.offset !== curSel.focus.offset ||
        targetSel.focus.path.length !== curSel.focus.path.length ||
        targetSel.focus.path.some((v, i) => v !== curSel.focus.path[i])
      ) {
        tx.setSelection(targetSel);
      }
      if (builtin) {
        tx.run(builtin, isBreak ? { root } : { text });
        return;
      }
      const rt = getSurfaceRuntime(editor);
      if (rt) {
        dispatchFn(rt, tx, targetName, text ?? '', (rep: unknown) => {
          if (isBreak) {
            onBreak(tx);
            return;
          }
          const val = isString(rep) ? rep : (text ?? '');
          if (val) onText(tx, val);
        });
      }
    });
  },
};
