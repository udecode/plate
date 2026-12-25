export const BASELINE_PATH =
  'tooling/config/retired-api-teaching-baseline.json';

export const RETIRED_API_RULES = [
  'inline-retired-api',
  'legacy-fence',
  'retired-receiver-getter',
  'retired-receiver-member',
  'retired-symbol',
];

export const RETIRED_SYMBOLS = new Set([
  'BaseAudioPlugin',
  'BaseBlockquotePlugin',
  'BaseBoardArrowPlugin',
  'BaseBoardFramePlugin',
  'BaseBoardGeoPlugin',
  'BaseBoardImagePlugin',
  'BaseBoardNotePlugin',
  'BaseBoardPlugin',
  'BaseBoardStrokePlugin',
  'BaseBoardTextPlugin',
  'BaseBoldPlugin',
  'BaseBookmarkPlugin',
  'BaseCalloutPlugin',
  'BaseCalloutPluginOptions',
  'BaseCodeBlockPlugin',
  'BaseCodeHighlightPlugin',
  'BaseCodePlugin',
  'BaseColumnGroupPlugin',
  'BaseColumnItemPlugin',
  'BaseColumnPluginOptions',
  'BaseCommentsPlugin',
  'BaseDatabasePlugin',
  'BaseDatabasePluginOptions',
  'BaseDatabasePluginState',
  'BaseDatePlugin',
  'BaseDatePluginOptions',
  'BaseDetailsPlugin',
  'BaseDetailsPluginOptions',
  'BaseDetailsSummaryPlugin',
  'BaseDndPlugin',
  'BaseEquationPlugin',
  'BaseFieldPlugin',
  'BaseFilePlugin',
  'BaseFindPlugin',
  'BaseFindPluginOptions',
  'BaseFontBackgroundColorPlugin',
  'BaseFontColorPlugin',
  'BaseFontFamilyPlugin',
  'BaseFontSizePlugin',
  'BaseFootnoteDefinitionPlugin',
  'BaseFootnoteDefinitionPluginOptions',
  'BaseFootnotePlugin',
  'BaseFootnotePluginOptions',
  'BaseFormatPainterPlugin',
  'BaseFormattingPlugin',
  'BaseHeadingPlugin',
  'BaseHighlightPlugin',
  'BaseHorizontalRulePlugin',
  'BaseImagePlugin',
  'BaseIndentPlugin',
  'BaseIndentPluginOptions',
  'BaseInkPlugin',
  'BaseInlineEquationPlugin',
  'BaseItalicPlugin',
  'BaseKbdPlugin',
  'BaseLineHeightPlugin',
  'BaseLinkPlugin',
  'BaseLintOptions',
  'BaseLintPlugin',
  'BaseListPlugin',
  'BaseListPluginOptions',
  'BaseLiveMarkdownPlugin',
  'BaseLockPlugin',
  'BaseMediaEmbedPlugin',
  'BaseMediaPluginOptions',
  'BaseMentionPlugin',
  'BaseMentionPluginOptions',
  'BaseNonPrintingPlugin',
  'BaseNonPrintingPluginOptions',
  'BasePageFlowPlugin',
  'BasePaginationPlugin',
  'BaseParagraphBorderPlugin',
  'BaseParagraphPlugin',
  'BaseParagraphShadingPlugin',
  'BaseReferencePlugin',
  'BaseScriptPlugin',
  'BaseStrikethroughPlugin',
  'BaseTableCellPlugin',
  'BaseTablePlugin',
  'BaseTableRowPlugin',
  'BaseTextAlignPlugin',
  'BaseTocPlugin',
  'BaseTocPluginOptions',
  'BaseTocPluginState',
  'BaseUnderlinePlugin',
  'BaseUploadOptions',
  'BaseUploadPlugin',
  'BaseVideoPlugin',
  'CanTransaction',
  'DecorationSourceObject',
  'DocxImportInline',
  'EditorContent',
  'EditorContentProps',
  'EditorController',
  'EditorControllerProps',
  'EditorProvider',
  'EditorProviderProps',
  'EditorRuntimeCarrier',
  'EditorViewProps',
  'PlateContent',
  'PlateElement',
  'PlateLeaf',
  'PlateStatic',
  'PlateText',
  'ReadElement',
  'RenderElementProps',
  'RenderLeafProps',
  'RenderPlaceholderProps',
  'RenderTextProps',
  'RenderUnknownElementProps',
  'RenderVoidProps',
  'SlateElement',
  'SlateLeaf',
  'createEditorView',
  'createPlateEditor',
  'createPlatePlugin',
  'createSlateEditor',
  'createSlatePlugin',
  'toPlatePlugin',
  'toReactPlugin',
  'usePlateEditor',
]);

export const RETIRED_MEMBER_BAGS = new Set(['api', 'read', 'tf', 'update']);
export const RETIRED_DESTRUCTURED_EDITOR_BAGS = new Set(['api', 'tf']);
export const RETIRED_TX_BAGS = new Set(['marks', 'nodes', 'selection']);
export const RETIRED_GETTER_METHODS = new Set(['getApi', 'getTransforms']);

export const EDITOR_RECEIVER_RE = /^(?:editor|[a-z][A-Za-z0-9]*Editor)$/u;
export const EDITOR_REF_RECEIVER_RE =
  /^(?:editor|[a-z][A-Za-z0-9]*Editor)Ref$/u;
export const EDITOR_CALL_CALLEE_RE =
  /^(?:use(?:Create|Plate)?Editor(?:Ref)?|create(?:Plate|Slate)?Editor)$/u;
export const TX_RECEIVER_RE = /^(?:tx|[a-z][A-Za-z0-9]*Tx)$/u;

const RECEIVER_CORE_SRC =
  '(?:[A-Za-z_$][\\w$]*\\.)?(?:(?:use(?:Create|Plate)?Editor(?:Ref)?|create(?:Plate|Slate)?Editor)\\s*\\([^)]*\\)|(?:editor|[a-z][A-Za-z0-9]*Editor)(?:Ref(?:!|\\?)?\\.current)?)';
const RECEIVER_SRC = `(?:\\(\\s*${RECEIVER_CORE_SRC}\\s+as\\s+[^)]+\\)|${RECEIVER_CORE_SRC})!?`;
const TX_SRC = '(?:[A-Za-z_$][\\w$]*\\.)?(?:tx|[a-z][A-Za-z0-9]*Tx)!?';
const MEMBER_SRC = '([A-Za-z_$][\\w$]*|\\*|\\{[^}]+\\}|<[^>\\r\\n`]+>)';

const FALLBACK_BAG_ACCESS_RE = new RegExp(
  `(?<![\\w$])${RECEIVER_SRC}(?:\\??\\.(api|tf|read|update)|\\??\\.?\\[\\s*['"](api|tf|read|update)['"]\\s*\\])(?:\\??\\.${MEMBER_SRC}|\\??\\.?\\[)`,
  'gu'
);
const FALLBACK_UPDATE_OPEN_RE = new RegExp(
  `(?<![\\w$])${RECEIVER_SRC}\\??\\.update\\s*\\(`,
  'gu'
);
const UPDATE_CHAIN_TAIL_RE = new RegExp(
  `^\\s*(?:\\??\\.${MEMBER_SRC}|\\??\\.?\\[)`,
  'u'
);
const FALLBACK_TX_BAG_RE = new RegExp(
  `(?<![\\w$])${TX_SRC}(?:\\??\\.(nodes|marks|selection)(?:\\??\\.${MEMBER_SRC}|\\??\\.?\\[)|\\??\\.?\\[\\s*['"](nodes|marks|selection)['"]\\s*\\])`,
  'gu'
);
const FALLBACK_GETTER_RE = new RegExp(
  `(?<![\\w$])${RECEIVER_SRC}(?:\\??\\.(getApi|getTransforms)|\\??\\.?\\[\\s*['"](getApi|getTransforms)['"]\\s*\\])(?:\\s*<(?:[^<>\\r\\n\`]|<[^<>\\r\\n\`]*>)+>)?\\s*(?:\\??\\.)?\\(`,
  'gu'
);
const FALLBACK_DESTRUCTURE_EDITOR_RE = new RegExp(
  `\\{([^}]*)\\}\\s*=\\s*${RECEIVER_SRC}(?![\\w$])`,
  'gu'
);
const FALLBACK_DESTRUCTURE_TX_RE = new RegExp(
  `\\{([^}]*)\\}\\s*=\\s*${TX_SRC}(?![\\w$])`,
  'gu'
);
export const RETIRED_SYMBOL_WORD_RE = new RegExp(
  `\\b(${[...RETIRED_SYMBOLS].sort().join('|')})\\b`,
  'gu'
);

export function makeFinding(rule, file, line, pattern, lineText) {
  const identity = `${pattern} | ${lineText.trim()}`;
  return {
    file,
    identity,
    line,
    pattern,
    rule,
  };
}

function findMatchingParen(text, openIndex) {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function scanUpdateChains(lineText, lineNum, pushUnique, memberRule) {
  for (const match of lineText.matchAll(FALLBACK_UPDATE_OPEN_RE)) {
    const openIndex = match.index + match[0].length - 1;
    const closeIndex = findMatchingParen(lineText, openIndex);
    if (closeIndex === -1) continue;
    const argsText = lineText.slice(openIndex + 1, closeIndex);
    if (argsText.includes('=>') || /\bfunction\b/u.test(argsText)) continue;
    const tailMatch = UPDATE_CHAIN_TAIL_RE.exec(lineText.slice(closeIndex + 1));
    if (!tailMatch) continue;
    const member = tailMatch[1] ?? '[computed]';
    pushUnique(memberRule, lineNum, `editor.update().${member}`);
  }
}

export function scanTextPatterns(lineText, lineNum, pushUnique, ruleNames) {
  for (const match of lineText.matchAll(FALLBACK_BAG_ACCESS_RE)) {
    const bag = match[1] ?? match[2];
    const member = match[3] ?? '[computed]';
    pushUnique(ruleNames.member, lineNum, `editor.${bag}.${member}`);
  }
  scanUpdateChains(lineText, lineNum, pushUnique, ruleNames.member);
  for (const match of lineText.matchAll(FALLBACK_TX_BAG_RE)) {
    const dotBag = match[1];
    const bracketBag = match[3];
    if (dotBag) {
      const member = match[2] ?? '[computed]';
      pushUnique(ruleNames.member, lineNum, `tx.${dotBag}.${member}`);
    } else if (bracketBag) {
      pushUnique(ruleNames.member, lineNum, `tx.${bracketBag}`);
    }
  }
  for (const match of lineText.matchAll(FALLBACK_DESTRUCTURE_EDITOR_RE)) {
    for (const bagMatch of match[1].matchAll(/\b(api|tf)\b/gu)) {
      pushUnique(ruleNames.member, lineNum, `editor.${bagMatch[1]}`);
    }
  }
  for (const match of lineText.matchAll(FALLBACK_DESTRUCTURE_TX_RE)) {
    for (const bagMatch of match[1].matchAll(/\b(nodes|marks|selection)\b/gu)) {
      pushUnique(ruleNames.member, lineNum, `tx.${bagMatch[1]}`);
    }
  }
  for (const match of lineText.matchAll(FALLBACK_GETTER_RE)) {
    const getter = match[1] ?? match[2];
    pushUnique(ruleNames.getter, lineNum, `editor.${getter}()`);
  }
}
