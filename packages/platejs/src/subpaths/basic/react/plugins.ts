import {
  BaseParagraphPlugin,
  BaseHeadingPlugin,
  BaseBlockquotePlugin,
  BaseCodeBlockPlugin,
  BaseLinkPlugin,
  BaseHorizontalRulePlugin,
  BaseBoldPlugin,
  BaseItalicPlugin,
  BaseUnderlinePlugin,
  BaseStrikethroughPlugin,
  BaseCodePlugin,
  BaseHighlightPlugin,
  BaseKbdPlugin,
  BaseScriptPlugin,
  BaseTextAlignPlugin,
  BaseIndentPlugin,
  BaseFontColorPlugin,
  BaseFontBackgroundColorPlugin,
  BaseFontFamilyPlugin,
  BaseFontSizePlugin,
  BaseFormattingPlugin,
  BaseLineHeightPlugin,
  BasePageFlowPlugin,
  BaseParagraphBorderPlugin,
  BaseParagraphShadingPlugin,
  BaseBookmarkPlugin,
} from '../../root/base';

/* oxlint-disable plate/no-second-name -- v54 compatibility React plugin aliases kept under v54 scope freeze; expires 2027-02-28; approved zbeyens */
/** React plugin for paragraph blocks. */
export const ParagraphPlugin = BaseParagraphPlugin;

/** React plugin for heading blocks. */
export const HeadingPlugin = BaseHeadingPlugin;

/** React plugin for blockquote blocks. */
export const BlockquotePlugin = BaseBlockquotePlugin;

/** React plugin for fenced code blocks. */
export const CodeBlockPlugin = BaseCodeBlockPlugin;

/** React plugin for inline hyperlink elements. */
export const LinkPlugin = BaseLinkPlugin;

/** React plugin for horizontal rule divider blocks. */
export const HorizontalRulePlugin = BaseHorizontalRulePlugin;

/** React plugin for bold text marks. */
export const BoldPlugin = BaseBoldPlugin;

/** React plugin for italic text marks. */
export const ItalicPlugin = BaseItalicPlugin;

/** React plugin for underline text marks. */
export const UnderlinePlugin = BaseUnderlinePlugin;

/** React plugin for strikethrough text marks. */
export const StrikethroughPlugin = BaseStrikethroughPlugin;

/** React plugin for inline code marks. */
export const CodePlugin = BaseCodePlugin;

/** React plugin for highlighted text marks. */
export const HighlightPlugin = BaseHighlightPlugin;

/** React plugin for inline keyboard shortcut marks. */
export const KbdPlugin = BaseKbdPlugin;

/** React plugin for subscript and superscript text marks. */
export const ScriptPlugin = BaseScriptPlugin;

/** React plugin for block text alignment. */
export const TextAlignPlugin = BaseTextAlignPlugin;

/** React plugin for block indentation and first-line indents. */
export const IndentPlugin = BaseIndentPlugin;

/** React plugin for text foreground color marks. */
export const FontColorPlugin = BaseFontColorPlugin;

/** React plugin for text background color marks. */
export const FontBackgroundColorPlugin = BaseFontBackgroundColorPlugin;

/** React plugin for text font family marks. */
export const FontFamilyPlugin = BaseFontFamilyPlugin;

/** React plugin for text font size marks. */
export const FontSizePlugin = BaseFontSizePlugin;

/** React plugin for clearing formatting and changing text capitalization. */
export const FormattingPlugin = BaseFormattingPlugin;

/** React plugin for paragraph line height and spacing. */
export const LineHeightPlugin = BaseLineHeightPlugin;

/** React plugin for pagination flow properties such as keep-with-next and page breaks. */
export const PageFlowPlugin = BasePageFlowPlugin;

/** React plugin for paragraph border styling. */
export const ParagraphBorderPlugin = BaseParagraphBorderPlugin;

/** React plugin for paragraph background shading. */
export const ParagraphShadingPlugin = BaseParagraphShadingPlugin;

/** React plugin for named document bookmarks and anchor links. */
export const BookmarkPlugin = BaseBookmarkPlugin;

export {
  blockquoteInsert,
  blockquoteToggle,
  blockquoteUntab,
  blockquoteUpsert,
  blockquoteWrap,
  boldIsActive,
  boldToggle,
  codeBlockInsert,
  codeBlockSelectAll,
  codeBlockSet,
  codeBlockTab,
  codeBlockToggle,
  codeBlockUntab,
  codeBlockUpsert,
  codeIsActive,
  codeToggle,
  headingCanSetLevel,
  headingInsert,
  type HeadingInsertProps,
  headingIsActive,
  headingLevel,
  headingSetLevel,
  headingToggle,
  headingUpsert,
  highlightIsActive,
  highlightToggle,
  horizontalRuleInsert,
  horizontalRuleUpsert,
  isBasicMarkActive,
  italicIsActive,
  italicToggle,
  linkGetAttributes,
  linkParseDraft,
  linkUnwrap,
  type LinkUnwrapOptions,
  linkUpsert,
  type LinkUpsertOptions,
  paragraphRemove,
  type ParagraphRemoveOptions,
  paragraphToggle,
  paragraphUpsert,
  strikethroughIsActive,
  strikethroughToggle,
  toggleBasicMark,
  underlineIsActive,
  underlineToggle,
} from '../../root/plugins';
export {
  bookmarkAtSelection,
  bookmarkCanSet,
  bookmarkCurrent,
  bookmarkFind,
  bookmarkJump,
  bookmarkList,
  bookmarkRemove,
  bookmarkRename,
  bookmarkResolve,
  bookmarkSet,
} from '../../root/plugins';
export {
  formattingApply,
  formattingCapitalize,
  type FormattingCapitalizeMode,
  type FormattingCapitalizeOptions,
  formattingCapture,
  formattingClear,
} from '../../../features/basic-styles/formatting';
export {
  type IndentChangeOptions,
  indentClear,
  indentDecrease,
  indentIncrease,
  indentSet,
  indentSetParagraphIndent,
  indentSetTabStops,
  type ParagraphIndentInput,
} from '../../../features/list/indent-api';
export {
  fontBackgroundColorClear,
  fontBackgroundColorIsActive,
  fontBackgroundColorSet,
  fontBackgroundColorValue,
  fontColorClear,
  fontColorIsActive,
  fontColorSet,
  fontColorValue,
  fontFamilyClear,
  fontFamilyIsActive,
  fontFamilySet,
  fontFamilyValue,
  fontSizeClear,
  fontSizeIsActive,
  fontSizeSet,
  fontSizeValue,
  kbdIsActive,
  kbdToggle,
  scriptClear,
  scriptIsActive,
  scriptSet,
  scriptToggle,
  scriptValue,
} from '../../../features/basic-styles/marks';
export {
  pageFlowClear,
  pageFlowKeepLinesTogether,
  pageFlowKeepWithNext,
  pageFlowPageBreakAfter,
  pageFlowPageBreakBefore,
  pageFlowRead,
  type PageFlowReadValue,
  pageFlowSetKeepLinesTogether,
  pageFlowSetKeepWithNext,
  pageFlowSetPageBreakAfter,
  pageFlowSetPageBreakBefore,
  pageFlowSetWidowControl,
  type PageFlowTargetOptions,
  pageFlowWidowControl,
} from '../../../features/basic-styles/page-flow';
export {
  lineHeightClear,
  lineHeightClearSpacing,
  lineHeightSet,
  lineHeightSetSpacing,
  lineHeightValue,
  paragraphBorderClear,
  paragraphBorderSet,
  paragraphShadingClear,
  paragraphShadingSet,
  textAlignClear,
  textAlignSet,
  textAlignValue,
} from '../../../features/basic-styles/paragraph';
