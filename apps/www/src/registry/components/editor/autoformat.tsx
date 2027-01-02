'use client';

import {
  createTextSubstitutionInputRule,
  defineInputRule,
  definePlugin,
  ends,
  point,
  replace,
  select,
} from 'platejs';

const arrowsRule = createTextSubstitutionInputRule({
  '->': '→',
  '<-': '←',
  '<==': '⇐',
  '=>': '⇒',
  '≤=': '⇐',
});

const comparisonsRule = createTextSubstitutionInputRule({
  '!<': '≮',
  '!<=': '≰',
  '!>': '≯',
  '!>=': '≱',
  '<=': '≤',
  '>=': '≥',
  '≮=': '≰',
  '≯=': '≱',
});

const equalityRule = createTextSubstitutionInputRule({
  '!=': '≠',
  '!==': '≢',
  '!~=': '≉',
  '~=': '≈',
  '≠=': '≢',
});

const fractionsRule = createTextSubstitutionInputRule({
  '1/10': '⅒',
  '1/2': '½',
  '1/3': '⅓',
  '1/4': '¼',
  '1/5': '⅕',
  '1/6': '⅙',
  '1/7': '⅐',
  '1/8': '⅛',
  '1/9': '⅑',
  '2/3': '⅔',
  '2/5': '⅖',
  '3/4': '¾',
  '3/5': '⅗',
  '3/8': '⅜',
  '4/5': '⅘',
  '5/6': '⅚',
  '5/8': '⅝',
  '7/8': '⅞',
});

const legalRule = createTextSubstitutionInputRule({
  '(C)': '©',
  '(R)': '®',
  '(TM)': '™',
  '(c)': '©',
  '(r)': '®',
  '(tm)': '™',
});

const legalHtmlRule = createTextSubstitutionInputRule({
  '&copy;': '©',
  '&reg;': '®',
  '&sect;': '§',
  '&trade;': '™',
});

const operatorsRule = createTextSubstitutionInputRule({
  '%%': '‰',
  '%%%': '‱',
  '+-': '±',
  '‰%': '‱',
});

const punctuationRule = createTextSubstitutionInputRule({
  '<<': '«',
  '>>': '»',
});

const superscriptSymbolsRule = createTextSubstitutionInputRule({
  '^o': '°',
});

const smartQuotesRule = {
  match: /(?:^|[\s([{])(["'])|(["'])$/u,
  run: ({
    match,
    range,
    tx,
  }: Parameters<typeof defineInputRule>[0]['run'] extends (
    ctx: infer C
  ) => unknown
    ? C
    : never) => {
    const { from, to, root } = ends(range);
    const open = match[1];
    const close = match[2];
    const quote = open ? (open === '"' ? '“' : '‘') : close === '"' ? '”' : '’';
    const start = open ? to - 1 : from;
    replace(tx, start, to, root, [{ text: quote }], 'precise');
    select(tx, point(start + 1, root));
    return true;
  },
};

const AutoformatShortcutsPlugin = definePlugin({
  key: 'autoformatShortcuts',
  build() {
    return [
      defineInputRule(legalRule),
      defineInputRule(legalHtmlRule),
      defineInputRule(arrowsRule),
      defineInputRule(comparisonsRule),
      defineInputRule(equalityRule),
      defineInputRule(fractionsRule),
      defineInputRule(operatorsRule),
      defineInputRule(punctuationRule),
      defineInputRule(smartQuotesRule),
      defineInputRule(superscriptSymbolsRule),
    ];
  },
});

export const AutoformatKit = [AutoformatShortcutsPlugin];
