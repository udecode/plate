import { toReactPlugin } from '../../react/react-plugin-compat';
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

/** React plugin for paragraph blocks. */
export const ParagraphPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseParagraphPlugin);

/** React plugin for heading blocks. */
export const HeadingPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseHeadingPlugin);

/** React plugin for blockquote blocks. */
export const BlockquotePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseBlockquotePlugin);

/** React plugin for fenced code blocks. */
export const CodeBlockPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseCodeBlockPlugin);

/** React plugin for inline hyperlink elements. */
export const LinkPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseLinkPlugin);

/** React plugin for horizontal rule divider blocks. */
export const HorizontalRulePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseHorizontalRulePlugin);

/** React plugin for bold text marks. */
export const BoldPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseBoldPlugin);

/** React plugin for italic text marks. */
export const ItalicPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseItalicPlugin);

/** React plugin for underline text marks. */
export const UnderlinePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseUnderlinePlugin);

/** React plugin for strikethrough text marks. */
export const StrikethroughPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseStrikethroughPlugin);

/** React plugin for inline code marks. */
export const CodePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseCodePlugin);

/** React plugin for highlighted text marks. */
export const HighlightPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseHighlightPlugin);

/** React plugin for inline keyboard shortcut marks. */
export const KbdPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseKbdPlugin);

/** React plugin for subscript and superscript text marks. */
export const ScriptPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseScriptPlugin);

/** React plugin for block text alignment. */
export const TextAlignPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseTextAlignPlugin);

/** React plugin for block indentation and first-line indents. */
export const IndentPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseIndentPlugin);

/** React plugin for text foreground color marks. */
export const FontColorPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFontColorPlugin);

/** React plugin for text background color marks. */
export const FontBackgroundColorPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFontBackgroundColorPlugin);

/** React plugin for text font family marks. */
export const FontFamilyPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFontFamilyPlugin);

/** React plugin for text font size marks. */
export const FontSizePlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFontSizePlugin);

/** React plugin for clearing formatting and changing text capitalization. */
export const FormattingPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseFormattingPlugin);

/** React plugin for paragraph line height and spacing. */
export const LineHeightPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseLineHeightPlugin);

/** React plugin for pagination flow properties such as keep-with-next and page breaks. */
export const PageFlowPlugin =
  /*#__PURE__*/
  toReactPlugin(BasePageFlowPlugin);

/** React plugin for paragraph border styling. */
export const ParagraphBorderPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseParagraphBorderPlugin);

/** React plugin for paragraph background shading. */
export const ParagraphShadingPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseParagraphShadingPlugin);

/** React plugin for named document bookmarks and anchor links. */
export const BookmarkPlugin =
  /*#__PURE__*/
  toReactPlugin(BaseBookmarkPlugin);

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
