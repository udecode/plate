import { pathCompare, sameValue } from './clone';
import type { EditorSurfaceRuntime } from './commit-pipeline';
import { inputSteps } from './commit-pipeline';
import type { Editor } from './editor-types';
import { isFunction, isObj, isString } from './plugin-utils';
import type { PluginInputRule } from './plugins';
import { valueGet } from './queries/roots';
import { marksGet } from './queries/selection';
import { normalizeRoot } from './step-validate';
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

export const hasInputRuleVeto = (
  editor: Editor,
  target: string | Readonly<Record<string, unknown>> | null | undefined
): boolean =>
  !!target &&
  ((!isString(target) && Boolean(target.code || target.kbd)) ||
    editor.kit.pluginsOrdered.some(({ handle }) =>
      editor.plugin(handle).contributions?.some((item: unknown) => {
        const e = item as {
          point?: { id?: unknown };
          value?: { element?: string; mark?: string };
        };
        return !!(
          e?.point?.id === 'input-rules.veto' &&
          e.value &&
          (isString(target)
            ? e.value.element === target
            : e.value.mark && target[e.value.mark])
        );
      })
    ));

function isVetoedInputAncestor(
  editor: Editor,
  doc: ReturnType<Transaction['getValue']>,
  path: Path,
  root?: string,
  legacyCode = false
): boolean {
  const { schema } = editor.kit;
  for (let i = path.length - 1; i > 0; i--) {
    const anc = getNodeAtDoc(doc, path.slice(0, i), root);
    if (!anc || !isElementNode(anc)) continue;
    const t = anc.type;
    if (
      schema.getElementSlicePolicy?.(t)?.plainText ||
      (legacyCode && /^code_?(?:block|line)$/i.test(t)) ||
      hasInputRuleVeto(editor, t)
    ) {
      return true;
    }
  }
  return false;
}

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
    return (cached = {
      text: before,
      range: { anchor: { path: [...path, first], offset: 0 }, focus: point },
    });
  };
  const isCollapsed =
    !selection ||
    (selection.kind === 'text' && sameValue(selection.anchor, selection.focus));
  return {
    data,
    editor,
    point,
    selection,
    text,
    isCollapsed,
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
    vetoed: (
      target?: InputTarget,
      marks?: Readonly<Record<string, unknown>> | null
    ) =>
      isVetoedInputAncestor(editor, doc, point.path, root) ||
      (target !== 'insertData' &&
        isCollapsed &&
        hasInputRuleVeto(editor, marks ?? node)),
  };
}

const ACTIVE_INPUT_RULE_EDITORS =
  /*#__PURE__*/
  new WeakSet<object>();
const pending =
  /*#__PURE__*/
  new WeakMap<Step, (commit: Commit) => void>();

function runKitInputRules(
  editor: Editor,
  trigger: 'insert' | 'paste',
  point: Point,
  root?: string,
  overrideText?: string,
  tx?: Transaction
): boolean {
  const rules = editor.kit.inputRules;
  if (!rules.length || ACTIVE_INPUT_RULE_EDITORS.has(editor)) return false;
  const doc = tx ? tx.getValue() : valueGet(editor);
  if (isVetoedInputAncestor(editor, doc, point.path, root, true)) {
    return false;
  }
  const isPaste = trigger === 'paste';
  let textToMatch: string;
  if (isPaste) {
    if (!isString(overrideText) || !overrideText) return false;
    textToMatch = overrideText;
  } else {
    const leaf = getNodeAtDoc(doc, point.path, root);
    if (!leaf || !isTextNode(leaf) || hasInputRuleVeto(editor, leaf)) {
      return false;
    }
    textToMatch = leaf.text.slice(0, point.offset);
  }
  ACTIVE_INPUT_RULE_EDITORS.add(editor);
  try {
    let inlineContext: ReturnType<typeof inputContext> | undefined;
    for (const rule of rules) {
      if (!rule || !(rule.match instanceof RegExp) || !isFunction(rule.run)) {
        continue;
      }
      const on = (rule as { readonly on?: string }).on ?? 'insert';
      if (isPaste ? on !== 'paste' : on !== 'insert' && on !== 'type') {
        continue;
      }
      const ctx =
        tx && rule.inline
          ? (inlineContext ??= inputContext(editor, tx, ''))
          : undefined;
      const match = (ctx?.getBlockStartText() ?? textToMatch).match(rule.match);
      if (match) {
        const n = tx?.steps.length;
        if (
          rule.run(editor, match, root ? { ...point, root } : point, ctx) ||
          (tx && tx.steps.length !== n)
        ) {
          return true;
        }
      }
    }
    return false;
  } finally {
    ACTIVE_INPUT_RULE_EDITORS.delete(editor);
  }
}
function afterInputCommit(commit: Commit) {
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
  if (isObj(value) && isFunction(value.then)) {
    void Promise.resolve()
      .then(() => value)
      .catch(report);
    throw new Error(message);
  }
}

function dispatchInput(
  rt: EditorSurfaceRuntime,
  tx: Transaction,
  target: InputTarget,
  text: string,
  proceed: (replacement?: unknown) => void,
  data?: Clipboard,
  at?: unknown,
  targetRoot?: string
) {
  const editor = rt.getEditor();
  const rules = editor.kit.inputRules;
  if (!rules.length) {
    proceed();
    return;
  }
  const context = inputContext(editor, tx, text, data);
  const marks = marksGet(editor);
  const caretRoot = normalizeRoot(
    context.selection?.root ?? context.point.root
  );
  const explicitAtRoot =
    at !== undefined && isObj(at) && isString((at as { root?: unknown }).root)
      ? (at as { root: string }).root
      : undefined;
  const effTargetRoot = normalizeRoot(explicitAtRoot ?? targetRoot);
  const rootMismatch =
    (at !== undefined || targetRoot !== undefined) &&
    effTargetRoot !== caretRoot;
  if (
    rootMismatch ||
    (at !== undefined &&
      (context.selection?.kind !== 'text' ||
        !isObj(at) ||
        !Array.isArray(at.path) ||
        pathCompare(at.path, context.point.path) !== 0 ||
        at.offset !== context.point.offset)) ||
    context.vetoed(target, marks)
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
        : isString(trigger)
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
    const draft = createTransactionHandle({
      kit: editor.kit,
      beforeValue: tx.getValue(),
      beforeSel: context.selection,
      beforeStoredMarks: marks,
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
        for (const step of draft.recordedSteps) tx.pushStep(step);
        if (draft.curStoredMarks !== marks) {
          tx.setStoredMarks(draft.curStoredMarks);
        }
      }
    } finally {
      draft.sealed = true;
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
        /^(?:collaboration|replace-range|skip-collab|history-skip)$/.test(t)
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

const revert =
  /*#__PURE__*/
  new WeakMap<Editor, { steps: readonly Step[]; version: number }>();
function armRevert(rt: EditorSurfaceRuntime, tx: Transaction, start: number) {
  const steps = tx.steps.slice(start);
  if (steps.length) {
    revert.set(rt.getEditor(), { steps, version: rt.getSession().version + 1 });
  }
}
function revertInput(rt: EditorSurfaceRuntime, tx: Transaction) {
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

export const isInputRuleActive = (editor: Editor) =>
  ACTIVE_INPUT_RULE_EDITORS.has(editor);

export {
  afterInputCommit,
  armRevert,
  dispatchInput,
  revertInput,
  runKitInputRules,
};
