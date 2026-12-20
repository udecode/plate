import { pathCompare, sameValue } from './clone';
import type { EditorSurfaceRuntime } from './commit-pipeline';
import type { Editor } from './editor-types';
import { isObj } from './plugin-utils';
import type { PluginInputRule } from './plugins';
import { getNodeAtDoc, invertStep } from './steps';
import type { Range } from './tree-api';
import { createTransactionHandle, type Transaction } from './tx';
import {
  type Commit,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Step,
} from './types';

type Clipboard = {
  readonly types?: readonly string[];
  readonly getData?: (type: string) => string;
};
type InputTarget = 'insertText' | 'insertData' | 'insertBreak';

export function inputContext(
  editor: Editor,
  tx: Transaction,
  text: string,
  data?: Clipboard
) {
  const selection = tx.selection();
  const point =
    selection?.kind === 'text' ? selection.focus : { path: [0, 0], offset: 0 };
  const root = selection?.root ?? point.root;
  const doc = tx.getValue();
  const path = point.path.slice(0, -1);
  const parent = getNodeAtDoc(doc, path, root);
  const index = point.path.at(-1) ?? 0;
  const block = parent && isElementNode(parent) ? parent : undefined;
  const leafAt = (position: number) => {
    const child = block?.children[position];
    return child && isTextNode(child) ? child : undefined;
  };
  const node = leafAt(index);
  let cached: { range: Range; text: string } | undefined;
  const start = () => {
    if (cached) return cached;
    let before = node?.text.slice(0, point.offset) ?? '';
    let first = index;
    while (first > 0) {
      const prev = leafAt(first - 1);
      if (!prev) break;
      before = prev.text + before;
      first -= 1;
    }
    cached = {
      text: before,
      range: { anchor: { path: [...path, first], offset: 0 }, focus: point },
    };
    return cached;
  };
  return {
    data,
    editor,
    point,
    selection,
    text,
    isCollapsed:
      !selection ||
      (selection.kind === 'text' &&
        sameValue(selection.anchor, selection.focus)),
    getBlockEntry: (): readonly [ElementNode, Path] | undefined =>
      block ? [block, path] : undefined,
    getBlockStartRange: () => start().range,
    getBlockStartText: () => start().text,
    getCharAfter: () => node?.text[point.offset],
    getCharBefore: () => node?.text[point.offset - 1],
    pointAt: (offset: number): Point => {
      let i = index;
      let pos = point.offset - start().text.length + offset;
      while (pos < 0 && i > 0) {
        i -= 1;
        const prev = leafAt(i);
        if (!prev) break;
        pos += prev.text.length;
      }
      return { ...point, path: [...path, i], offset: pos };
    },
    vetoed: () => {
      if (node?.code || node?.kbd) return true;
      for (let i = path.length; i > 0; i--) {
        const ancestor = getNodeAtDoc(doc, path.slice(0, i), root);
        if (!ancestor || !isElementNode(ancestor)) continue;
        const vetoes = editor.kit.pluginsOrdered.some(({ handle }) => {
          const { contributions } = editor.plugin(handle);
          return (
            Array.isArray(contributions) &&
            contributions.some(
              (item) =>
                item?.point?.id === 'input-rules.veto' &&
                item.value?.element === ancestor.type
            )
          );
        });
        if (vetoes) return true;
      }
      return false;
    },
  };
}

export const inputSteps = new WeakMap<object, () => readonly Step[]>();
const pending = new WeakMap<Step, (commit: Commit) => void>();
export function afterInputCommit(commit: Commit) {
  if (!commit.tags.includes('paste')) return;
  for (const step of commit.steps) {
    const cb = pending.get(step);
    if (cb) {
      pending.delete(step);
      cb(commit);
    }
  }
}

function syncOnly(
  value: unknown,
  message: string,
  report: (error: unknown) => void
) {
  if (
    value &&
    typeof value === 'object' &&
    'then' in value &&
    typeof value.then === 'function'
  ) {
    void (async () => {
      try {
        await (value as PromiseLike<unknown>);
      } catch (error) {
        report(error);
      }
    })();
    throw new Error(message);
  }
}

export function dispatchInput(
  rt: EditorSurfaceRuntime,
  tx: Transaction,
  target: InputTarget,
  text: string,
  proceed: (replacement?: unknown) => void,
  data?: Clipboard,
  at?: unknown
) {
  const editor = rt.getEditor();
  const rules = editor.kit.inputRules;
  if (!rules.length) {
    proceed();
    return;
  }
  const context = inputContext(editor, tx, text, data);
  if (
    (at !== undefined &&
      (!isObj(at) ||
        !('path' in at) ||
        !Array.isArray(at.path) ||
        pathCompare(at.path, context.point.path) !== 0 ||
        !('offset' in at) ||
        at.offset !== context.point.offset)) ||
    context.vetoed()
  ) {
    proceed();
    return;
  }
  const report = (pluginName?: string) => (cause: unknown) =>
    rt.getSession().getActiveHost()?.reportError?.({ cause, pluginName });
  let follow: { rule: PluginInputRule; match: unknown } | undefined;
  let taking: { rule: PluginInputRule; match: unknown } | undefined;
  for (const rule of rules) {
    if (rule.target !== target || (rule.followUp ? follow : taking)) continue;
    const { trigger } = rule;
    if (
      trigger &&
      !(trigger instanceof RegExp
        ? trigger.test(text)
        : typeof trigger === 'string'
          ? trigger === text
          : trigger.includes(text))
    ) {
      continue;
    }
    if (
      rule.mimeTypes &&
      !rule.mimeTypes.some((m) => data?.types?.includes(m))
    ) {
      continue;
    }
    const ctx = { ...context, plugin: rule.plugin };
    if (rule.enabled && !rule.enabled(ctx)) continue;
    const match = rule.resolve ? rule.resolve(ctx) : true;
    if (rule.followUp) {
      syncOnly(
        match,
        'An input rule follow-up must resolve synchronously.',
        report(rule.plugin?.key)
      );
    }
    if (match == null || match === false) continue;
    if (rule.followUp) follow = { rule, match };
    else if (rule.apply) taking = { rule, match };
  }
  const steps = inputSteps.get(rt.getSession()) ?? (() => tx.steps);
  const start = steps().length;
  if (taking) {
    const { rule, match } = taking;
    const marks = editor.read.marks();
    const draft = createTransactionHandle({
      kit: editor.kit,
      surfaces: editor.kit.surfaces,
      beforeValue: tx.getValue(),
      beforeSel: tx.selection(),
      beforeStoredMarks: marks,
      schema: editor.kit.schema,
      editor,
      onReplaceNode: () => {},
    });
    let declined = false;
    let continued = false;
    let input: unknown;
    try {
      rule.apply?.(
        {
          ...context,
          plugin: rule.plugin,
          tx: draft.txHandle,
          decline: () => {
            declined = true;
          },
          next: (value?: unknown) => {
            continued = true;
            input = value;
          },
        },
        match
      );
      if (!declined) {
        for (const step of draft.getSteps()) tx.pushStep(step);
        if (draft.getCurStoredMarks() !== marks) {
          tx.setStoredMarks(draft.getCurStoredMarks());
        }
      }
    } finally {
      draft.seal();
    }
    if (declined) proceed();
    else if (continued) proceed(input);
  } else proceed();
  if (!follow) return;
  const { rule, match } = follow;
  const root = rt.scopedRoot ?? context.selection?.root;
  const change = steps()
    .slice(start)
    .find((s) => s.kind !== 'setSelection' && 'path' in s && s.root === root);
  if (!change) return;
  pending.set(change, (commit) => {
    if (
      rt.isWriteBlocked() ||
      rt.isDestroyed() ||
      !rt.getHistoryPort() ||
      editor.kit.pluginsByKey.get('history')?.options.enabled === false ||
      commit.tags.some((t) =>
        [
          'collaboration',
          'replace-range',
          'skip-collab',
          'history-skip',
        ].includes(t)
      ) ||
      sameValue(commit.before, commit.after)
    ) {
      return;
    }
    const sink = report(rule.plugin?.key);
    try {
      rt.tx(
        (t) =>
          syncOnly(
            rule.followUp?.({ editor, tx: t }, match),
            'An input rule follow-up must be synchronous.',
            sink
          ),
        { merge: false }
      );
    } catch (error) {
      sink(error);
    }
  });
}

const revert = new WeakMap<
  Editor,
  { steps: readonly Step[]; version: number }
>();
export function armRevert(
  rt: EditorSurfaceRuntime,
  tx: Transaction,
  start: number
) {
  const steps = tx.steps.slice(start);
  if (steps.length) {
    revert.set(rt.getEditor(), { steps, version: rt.getSession().version + 1 });
  }
}
export function revertInput(rt: EditorSurfaceRuntime, tx: Transaction) {
  const editor = rt.getEditor();
  const saved = revert.get(editor);
  if (!saved) return false;
  revert.delete(editor);
  if (saved.version !== rt.getSession().version || tx.steps.length) {
    return false;
  }
  const committed = rt.getLastCommit()?.steps;
  if (
    !committed ||
    !sameValue(committed.slice(-saved.steps.length), saved.steps)
  ) {
    return false;
  }
  for (let i = saved.steps.length - 1; i >= 0; i--) {
    tx.pushStep(invertStep(saved.steps[i]));
  }
  return true;
}
