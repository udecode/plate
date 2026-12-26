import { pathCompare, sameValue } from './clone';
import {
  type EditorSurfaceRuntime,
  inputSteps,
  pendingInputCommits,
} from './commit-pipeline';
import type { Editor } from './editor-types';
import { facet } from './facet';
import {
  contributionFacet,
  inputRuleFacet,
  type PluginInputRule,
} from './facets';
import { isFunction, isObj, isString } from './plugin-utils';
import { valueGet } from './queries/roots';
import { marksGet } from './queries/selection';
import { normalizeRoot } from './step-validate';
import { getNodeAtDoc, invertStep } from './steps';
import type { Range } from './tree';
import { createTransactionHandle, type Transaction } from './tx';
import type * as T from './types';
import { isElementNode, isTextNode } from './types';

type Clipboard = {
  readonly getData?: (t: string) => string;
  readonly types?: readonly string[];
};
type InputTarget = 'insertBreak' | 'insertData' | 'insertText';
export const hasInputRuleVeto = (
  editor: Editor,
  target: string | Readonly<Record<string, unknown>> | null | undefined
): boolean => {
  if (!target) return false;
  return (
    (!isString(target) && Boolean(target.code || target.kbd)) ||
    facet(editor, contributionFacet).some((it) => {
      if (it.id !== 'input-rules.veto' || !isObj(it.value)) return false;
      const v = it.value as {
        readonly element?: string;
        readonly mark?: string;
      };
      return Boolean(
        isString(target) ? v.element === target : v.mark && target[v.mark]
      );
    })
  );
};
function isVetoedAncestor(
  editor: Editor,
  doc: ReturnType<Transaction['getValue']>,
  path: T.Path,
  root?: string,
  legacyCode = false
): boolean {
  const { schema } = editor.state;
  for (let i = path.length - 1; i > 0; i -= 1) {
    const anc = getNodeAtDoc(doc, path.slice(0, i), root);
    if (!anc || !isElementNode(anc)) continue;
    const t = anc.type;
    if (
      schema.getElementSlicePolicy?.(t)?.plainText ||
      hasInputRuleVeto(editor, t)
    ) {
      return true;
    }
    if (legacyCode && /^code_?(?:block|line)$/i.test(t)) return true;
  }
  return false;
}
export function inputContext(
  editor: Editor,
  tx: Transaction,
  text: string,
  data?: Clipboard
) {
  const sel = tx.selection();
  const point = sel?.kind === 'text' ? sel.focus : { offset: 0, path: [0, 0] };
  const root = sel?.root ?? point.root;
  const doc = tx.getValue();
  const path = point.path.slice(0, -1);
  const parent = getNodeAtDoc(doc, path, root);
  const index = point.path.at(-1) ?? 0;
  const block = parent && isElementNode(parent) ? parent : undefined;
  const leafAt = (pos: number) => {
    const ch = block?.children[pos];
    return ch && isTextNode(ch) ? ch : undefined;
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
      range: { anchor: { offset: 0, path: [...path, first] }, focus: point },
      text: before,
    });
  };
  const isCollapsed =
    !sel || (sel.kind === 'text' && sameValue(sel.anchor, sel.focus));
  return {
    data,
    editor,
    getBlockEntry: (): readonly [T.ElementNode, T.Path] | undefined =>
      block ? [block, path] : undefined,
    getBlockStartRange: () => start().range,
    getBlockStartText: () => start().text,
    getCharAfter: () => node?.text[point.offset],
    getCharBefore: () => node?.text[point.offset - 1],
    isCollapsed,
    point,
    pointAt: (offset: number): T.Point => {
      let i = index;
      let pos = point.offset - start().text.length + offset;
      while (pos < 0 && i > 0) {
        i -= 1;
        const prev = leafAt(i);
        if (!prev) break;
        pos += prev.text.length;
      }
      return { ...point, offset: pos, path: [...path, i] };
    },
    selection: sel,
    text,
    vetoed: (
      target?: InputTarget,
      marks?: Readonly<Record<string, unknown>> | null
    ) =>
      isVetoedAncestor(editor, doc, point.path, root) ||
      (target !== 'insertData' &&
        isCollapsed &&
        hasInputRuleVeto(editor, marks ?? node)),
  };
}
const ACTIVE =
  /*#__PURE__*/
  new WeakSet<object>();
function runKitInputRules(
  editor: Editor,
  trigger: 'insert' | 'paste',
  point: T.Point,
  root?: string,
  overrideText?: string,
  tx?: Transaction
): boolean {
  const rules = facet(editor, inputRuleFacet);
  if (!rules.length || ACTIVE.has(editor)) return false;
  const doc = tx ? tx.getValue() : valueGet(editor);
  if (isVetoedAncestor(editor, doc, point.path, root, true)) return false;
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
  ACTIVE.add(editor);
  try {
    let inlineCtx: ReturnType<typeof inputContext> | undefined;
    for (const r of rules) {
      if (!r || !(r.match instanceof RegExp) || !isFunction(r.run)) continue;
      const on = (r as { readonly on?: string }).on ?? 'insert';
      if (isPaste ? on !== 'paste' : on !== 'insert' && on !== 'type') continue;
      const ctx =
        tx && r.inline
          ? (inlineCtx ??= inputContext(editor, tx, ''))
          : undefined;
      const m = (ctx?.getBlockStartText() ?? textToMatch).match(r.match);
      if (!m) continue;
      const n = tx?.steps.length;
      const pt = root ? { ...point, root } : point;
      if (r.run(editor, m, pt, ctx) || (tx && tx.steps.length !== n)) {
        return true;
      }
    }
    return false;
  } finally {
    ACTIVE.delete(editor);
  }
}
function syncOnly(v: unknown, msg: string, report: (err: unknown) => void) {
  if (isObj(v) && isFunction(v.then)) {
    void Promise.resolve()
      .then(() => v)
      .catch(report);
    throw new Error(msg);
  }
}
const matchesTrigger = (tr: PluginInputRule['trigger'], text: string) =>
  !tr ||
  (tr instanceof RegExp
    ? tr.test(text)
    : isString(tr)
      ? tr === text
      : tr.includes(text));
function runTakingRule(
  editor: Editor,
  tx: Transaction,
  ctx0: ReturnType<typeof inputContext>,
  marks: Readonly<Record<string, unknown>>,
  rule: PluginInputRule,
  match: unknown,
  proceed: (replacement?: unknown) => void
) {
  const draft = createTransactionHandle({
    beforeSel: ctx0.selection,
    beforeStoredMarks: marks,
    beforeValue: tx.getValue(),
    editor,
    onReplaceNode: () => {},
    plugins: editor.state.plugins,
    schema: editor.state.schema,
  });
  let declined = false;
  let continued = false;
  let input: unknown;
  try {
    rule.apply?.(
      {
        ...ctx0,
        decline: () => {
          declined = true;
        },
        next: (v?: unknown) => {
          continued = true;
          input = v;
        },
        plugin: rule.plugin,
        tx: draft.txHandle,
      },
      match
    );
    if (!declined) {
      for (const s of draft.recordedSteps) tx.pushStep(s);
      if (draft.curStoredMarks !== marks) {
        tx.setStoredMarks(draft.curStoredMarks);
      }
    }
  } finally {
    draft.sealed = true;
  }
  if (declined) proceed();
  else if (continued) proceed(input);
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
  const rules = facet(editor, inputRuleFacet);
  if (!rules.length) {
    proceed();
    return;
  }
  const ctx0 = inputContext(editor, tx, text, data);
  const marks = marksGet(editor);
  const caretRoot = normalizeRoot(ctx0.selection?.root ?? ctx0.point.root);
  const atRoot =
    isObj(at) && isString((at as { root?: unknown }).root)
      ? (at as { root: string }).root
      : undefined;
  const badRoot =
    (at !== undefined || targetRoot !== undefined) &&
    normalizeRoot(atRoot ?? targetRoot) !== caretRoot;
  const badAt =
    at !== undefined &&
    (ctx0.selection?.kind !== 'text' ||
      !isObj(at) ||
      !Array.isArray(at.path) ||
      pathCompare(at.path, ctx0.point.path) !== 0 ||
      at.offset !== ctx0.point.offset);
  if (badRoot || badAt || ctx0.vetoed(target, marks)) {
    proceed();
    return;
  }
  const report = (pluginName?: string) => (cause: unknown) =>
    rt.getSession().getActiveHost()?.reportError?.({ cause, pluginName });
  let follow: { match: unknown; rule: PluginInputRule } | undefined;
  let taking: { match: unknown; rule: PluginInputRule } | undefined;
  for (const rule of rules) {
    if (rule.target !== target || (rule.followUp ? follow : taking)) continue;
    if (!matchesTrigger(rule.trigger, text)) continue;
    if (
      rule.mimeTypes &&
      !rule.mimeTypes.some((m) => data?.types?.includes(m))
    ) {
      continue;
    }
    const ctx = { ...ctx0, plugin: rule.plugin };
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
    if (rule.followUp) follow = { match, rule };
    else if (rule.apply) taking = { match, rule };
  }
  const steps = inputSteps.get(rt.getSession()) ?? (() => tx.steps);
  const start = steps().length;
  if (taking) {
    runTakingRule(
      editor,
      tx,
      ctx0,
      marks ?? {},
      taking.rule,
      taking.match,
      proceed
    );
  } else proceed();
  if (!follow) return;
  const { match, rule } = follow;
  const root = rt.scopedRoot ?? ctx0.selection?.root;
  const change = steps()
    .slice(start)
    .find((s) => s.kind !== 'setSelection' && 'path' in s && s.root === root);
  if (!change) return;
  pendingInputCommits.set(change, (commit) => {
    const hist = editor.state.plugins.pluginOptions.get('history') as
      | { readonly enabled?: boolean }
      | undefined;
    if (
      rt.isWriteBlocked() ||
      rt.isDestroyed() ||
      !rt.getHistoryPort() ||
      hist?.enabled === false
    ) {
      return;
    }
    if (sameValue(commit.before, commit.after)) return;
    if (
      commit.tags.some((t) =>
        /^(?:collaboration|replace-range|skip-collab|history-skip)$/.test(t)
      )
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
  new WeakMap<Editor, { steps: readonly T.Step[]; version: number }>();
function armRevert(rt: EditorSurfaceRuntime, tx: Transaction, start: number) {
  const steps = tx.steps.slice(start);
  if (steps.length) {
    revert.set(rt.getEditor(), { steps, version: rt.getSession().version + 1 });
  }
}
function revertInput(rt: EditorSurfaceRuntime, tx: Transaction) {
  const saved = revert.get(rt.getEditor());
  if (!saved) return false;
  revert.delete(rt.getEditor());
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
  for (let i = saved.steps.length - 1; i >= 0; i -= 1) {
    tx.pushStep(invertStep(saved.steps[i]));
  }
  return true;
}
export const isInputRuleActive = (editor: Editor) => ACTIVE.has(editor);
export { armRevert, dispatchInput, revertInput, runKitInputRules };
