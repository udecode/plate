import { androidKeys, lineKeys } from '../../core/mounted-keys';

export { androidKeys, lineKeys };

/** Default platform key plugins required by mounted Plate editors. */
export const DefaultKeyPlugins =
  /*#__PURE__*/
  Object.freeze([lineKeys, androidKeys] as const);

export {
  blockquoteInsert,
  BlockquotePlugin,
  BlockquoteToggle,
  blockquoteToggle,
  blockquoteUntab,
  blockquoteUpsert,
  blockquoteWrap,
} from './blockquote';
export {
  codeBlockInsert,
  CodeBlockPlugin,
  CodeBlockToggle,
  codeBlockSelectAll,
  codeBlockSet,
  codeBlockTab,
  codeBlockToggle,
  codeBlockUntab,
  codeBlockUpsert,
} from './code-block';
export {
  CodeHighlightPlugin,
  type CodeHighlightLowlight,
  type CodeHighlightPluginState,
} from './code-highlight';
export {
  headingCanSetLevel,
  headingInsert,
  type HeadingInsertProps,
  headingIsActive,
  headingLevel,
  HeadingPlugin,
  headingSetLevel,
  headingToggle,
  headingUpsert,
} from './heading';
export {
  horizontalRuleInsert,
  HorizontalRulePlugin,
  horizontalRuleUpsert,
} from './horizontal-rule';
export {
  type LinkElement,
  linkGetAttributes,
  linkParseDraft,
  LinkPlugin,
  linkUnwrap,
  type LinkUnwrapOptions,
  linkUpsert,
  type LinkUpsertOptions,
} from './link';
export {
  boldIsActive,
  BoldPlugin,
  boldToggle,
  codeIsActive,
  CodePlugin,
  codeToggle,
  highlightIsActive,
  HighlightPlugin,
  highlightToggle,
  isBasicMarkActive,
  italicIsActive,
  ItalicPlugin,
  italicToggle,
  strikethroughIsActive,
  StrikethroughPlugin,
  strikethroughToggle,
  toggleBasicMark,
  underlineIsActive,
  UnderlinePlugin,
  underlineToggle,
} from './marks';
export {
  ParagraphPlugin,
  type ParagraphPluginOptions,
  paragraphRemove,
  type ParagraphRemoveOptions,
  paragraphToggle,
  paragraphUpsert,
} from './paragraph';
