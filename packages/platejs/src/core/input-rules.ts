import { InsertBreak, InsertText, override } from './commands';
import type { Editor } from './editor';
import { historyOf } from './editor';
import {
  defineFacet,
  facet,
  type FacetNode,
  type Plugin,
  provide,
} from './facet';
import { lifecycleFacet } from './facets';
import { setMark } from './format';
import {
  chainAt,
  elementOf,
  ends,
  innerText,
  isCollapsed,
  point,
  rangeOf,
  runsIn,
  span,
  textblockAt,
  textOf,
} from './read';
import { editorOf, hostOf, type Reader, stateOf } from './reader';
import type {
  Block,
  EditorState,
  Json,
  Props,
  Span,
  Transaction,
} from './types';
import { replace, select } from './verbs';

/** Context passed to an `InputRule`'s `run` callback with the transaction, regex match, range, and block. */
export interface InputRuleContext {
  readonly tx: Transaction;
  readonly match: RegExpExecArray;
  /** Where the matched text is. It is still in the document. */
  readonly range: Span;
  readonly block: Block;
}
/** Turns typed text into something else, such as `# ` into a heading. */
export interface InputRule {
  /** Matched against the text of the block up to the caret, with what was just typed. */
  readonly match: RegExp;
  /** When it runs: after typed text, or on Enter in place of the split. */
  readonly on?: 'text' | 'break';
  readonly pluginKey?: string;
  /** Higher runs first. */
  readonly priority?: number;
  enabled?(context: Readonly<{ editor: Editor; block: Block }>): boolean;
  /** Returns false when it does not apply after all. */
  run(context: InputRuleContext): boolean | void;
}
/** Facet collecting registered text and break input rules ordered by descending priority. */
export const inputRuleFacet =
  /*#__PURE__*/
  defineFacet<InputRule>('inputRule', (rules) =>
    [...rules].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
  );
/** Names an element or a mark whose text no input rule may touch, as in code. */
export type InputRuleVeto = Readonly<{ element?: string; mark?: string }>;
export const inputRuleVetoFacet =
  /*#__PURE__*/
  defineFacet<InputRuleVeto>('inputRuleVeto');
/** Provides an input-rule veto blocking rules inside a specific element or mark. */
export const inputRuleVeto = (veto: InputRuleVeto): FacetNode =>
  provide(inputRuleVetoFacet, veto);

type Hit = Pick<InputRuleContext, 'match' | 'range' | 'block'> &
  Readonly<{ rule: InputRule }>;
/** The rules that match the text before the caret, one after the other. */
function* hitsAt(reader: Reader, on: 'text' | 'break'): Generator<Hit> {
  const state = stateOf(reader);
  const rules = facet(state, inputRuleFacet).filter(
    (rule) => (rule.on ?? 'text') === on
  );
  const range = rangeOf(state.selection);
  if (!range || !rules.length || !isCollapsed(range)) return;
  const { from: pos, root } = ends(range);
  const block = textblockAt(state, range.anchor);
  if (!block) return;
  const line = innerText(state, block).slice(0, pos - block.start);
  for (const rule of rules) {
    const match = rule.match.exec(line);
    if (!match) continue;
    const from = block.start + match.index;
    const found = span(from, from + match[0].length, root);
    if (isVetoed(state, found)) return;
    if (rule.enabled?.({ editor: editorOf(state), block }) === false) continue;
    yield { rule, match, range: found, block };
  }
}
/**
 * Runs the first rule that matches the text before the caret. A rule is an undo step of its own, so the first undo gives
 * the typed text back.
 */
export function applyInputRules(editor: Editor): boolean {
  const history = historyOf(editor);
  for (const { rule, ...hit } of hitsAt(editor, 'text')) {
    let isDone = false;
    history?.boundary();
    editor.update((tx) => {
      isDone = rule.run({ tx, ...hit }) !== false;
    });
    history?.boundary();
    if (isDone) return true;
  }
  return false;
}
const INPUT_RULE_TEXT_EFFECT = 'core.input-rule-text';
const running: readonly Plugin[] = [
  /*#__PURE__*/
  override(InsertText, ({ tx, input, next }) => {
    const isDone = next();
    if (isDone && input.length > 0 && !hostOf(tx).isDry) {
      tx.emit(INPUT_RULE_TEXT_EFFECT, input);
    }
    return isDone;
  }),
  /*#__PURE__*/
  provide(lifecycleFacet, {
    key: 'core-input-rules',
    onCommit({ editor, receipt }) {
      const input = receipt.change.effects.findLast(
        ({ key }) => key === INPUT_RULE_TEXT_EFFECT
      )?.value;
      const range = rangeOf(editor.selection);
      if (typeof input !== 'string' || !range) return;
      const { to: pos, root } = ends(range);
      const typed = span(Math.max(0, pos - input.length), pos, root);
      if (textOf(editor, typed) === input) applyInputRules(editor);
    },
  }),
  /*#__PURE__*/
  override(InsertBreak, ({ tx, input, next }) => {
    for (const { rule, ...hit } of input.soft ? [] : hitsAt(tx, 'break')) {
      if (rule.run({ tx, ...hit }) !== false) return true;
    }
    return next();
  }),
];
/** Makes a rule for typed text. It runs for what a user types, and not for edits that code makes. */
export const defineInputRule = (rule: InputRule): readonly Plugin[] => [
  provide(inputRuleFacet, rule),
  running,
];
/** Registers the rules a plugin was configured with, under its key. */
export const configuredRules = (
  pluginKey: string,
  rules: readonly InputRule[] = []
): readonly Plugin[] =>
  rules.flatMap((rule) =>
    defineInputRule({ ...rule, pluginKey: rule.pluginKey ?? pluginKey })
  );
function isVetoed(state: EditorState, range: Span): boolean {
  const vetoes = facet(state, inputRuleVetoFacet);
  if (!vetoes.length) return false;
  const chain = chainAt(state, range.focus);
  if (
    vetoes.some(({ element }) => chain.some((b) => b.node.type === element))
  ) {
    return true;
  }
  const marks = vetoes.flatMap(({ mark }) => mark ?? []);
  if (!marks.length) return false;
  for (const run of runsIn(state.doc, range)) {
    if (marks.some((name) => (run.marks[name] ?? null) !== null)) return true;
  }
  return false;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const swap = (tx: Transaction, range: Span, text: string, marks: Props) => {
  const { from, to, root } = ends(range);
  replace(tx, from, to, root, [{ ...marks, text }], 'precise');
  select(tx, point(from + text.length, root));
};
/** Props text between two delimiters, such as `**bold**`, when the last one is typed. */
export function createMarkInputRule({
  marks,
  start,
  end = start,
  value = true,
  ...rest
}: Readonly<{
  /** Names of the marks it sets. */
  marks: readonly string[];
  start: string;
  end?: string;
  value?: Json;
  pluginKey?: string;
  priority?: number;
}>): InputRule {
  const [open, close] = [escape(start), escape(end)];
  const first = escape(start.charAt(0));
  return {
    ...rest,
    match: new RegExp(
      `(?<![${first}\\w])${open}(?!\\s)((?:(?!${close}).)+?)(?<!\\s)${close}$`,
      'su'
    ),
    run({ tx, match, range }) {
      const inner = match[1] ?? '';
      const { from, to, root } = ends(range);
      if (inner.includes('\uFFFC')) return false;
      replace(tx, to - end.length, to, root, [], 'precise');
      replace(tx, from, from + start.length, root, [], 'precise');
      const last = from + inner.length;
      for (const name of marks) {
        setMark(tx, name, value, span(from, last, root));
      }
      select(tx, point(last, root));
      tx.marks(Object.fromEntries(marks.map((name) => [name, null])));
      return true;
    },
  };
}
/** Replaces typed text with other text, such as `->` with an arrow. */
export function createTextSubstitutionInputRule(
  replacements: Readonly<Record<string, string>>,
  rest: Pick<InputRule, 'enabled' | 'pluginKey' | 'priority'> = {}
): InputRule {
  const found = Object.keys(replacements).sort((a, b) => b.length - a.length);
  return {
    ...rest,
    match: new RegExp(
      found.length ? `(?:${found.map(escape).join('|')})$` : '$^'
    ),
    run({ tx, match, range }) {
      let marks: Props = {};
      for (const hit of tx.state.doc.nodes(range)) {
        const node = hit[2];
        if (node.text !== undefined) {
          const { text: _, ...own } = node;
          marks = own as Props;
        }
      }
      swap(tx, range, replacements[match[0]] ?? match[0], marks);
    },
  };
}
/** Changes the block when its text starts with a pattern, such as `# ` or `- `. The matched text goes away. */
export const createBlockInputRule = ({
  match,
  run,
  ...rest
}: Omit<InputRule, 'match'> &
  Readonly<{ match: RegExp | string }>): InputRule => ({
  ...rest,
  match:
    typeof match === 'string'
      ? new RegExp(`^${escape(match)}$`)
      : new RegExp(`^(?:${match.source})$`, match.flags),
  run(context) {
    const { from, to, root } = ends(context.range);
    replace(context.tx, from, to, root, [], 'precise');
    const updated = elementOf(context.tx, context.block.key);
    return run(updated ? { ...context, block: updated } : context);
  },
});
