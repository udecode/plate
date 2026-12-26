import { HistoryPlugin, TrailingBlockPlugin } from 'platejs';
import { WordPastePlugin } from 'platejs/docx/paste';
import { HtmlPlugin } from 'platejs/html';
import { MarkdownPlugin } from 'platejs/markdown';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/bidi';
import remarkCjkFriendly from 'remark-cjk-friendly/bidi';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

import { AIKit } from './ai';
import { AlignKit } from './align';
import { AutoformatKit } from './autoformat';
import { BasicBlocksKit } from './basic-blocks';
import { BasicMarksKit } from './basic-marks';
import { BlockMenuKit } from './block-menu';
import { BlockPlaceholderKit } from './block-placeholder';
import { CalloutKit } from './callout';
import { CodeBlockKit } from './code-block';
import { ColumnKit } from './column';
import { DateKit } from './date';
import { DetailsKit } from './details';
import { DndKit } from './dnd';
import { EmojiKit } from './emoji';
import { ExitBreakKit } from './exit-break';
import { FixedToolbarKit } from './fixed-toolbar-buttons';
import { FloatingToolbarKit } from './floating-toolbar-buttons';
import { FontKit } from './font';
import { FootnoteKit } from './footnote';
import { FormatPainterKit } from './format-painter';
import { FormattingKit } from './formatting';
import { LineHeightKit } from './line-height';
import { LinkKit } from './link';
import { ListKit } from './list';
import { MathKit } from './math';
import { MediaKit } from './media';
import { MentionKit } from './mention';
import { SlashKit } from './slash';
import { SuggestionKit } from './suggestion';
import { TableKit } from './table';
import { TocKit } from './toc';
import { UploadKit } from './upload';

export const EditorKit = [
  ...AIKit,
  ...BlockMenuKit,

  // Elements
  ...BasicBlocksKit,
  ...CodeBlockKit,
  ...TableKit,
  ...DetailsKit,
  ...TocKit,
  ...MediaKit,
  ...UploadKit,
  ...CalloutKit,
  ...ColumnKit,
  ...MathKit,
  ...DateKit,
  ...LinkKit,
  ...MentionKit,
  ...FootnoteKit,

  // Marks
  ...BasicMarksKit,
  ...FontKit,

  // Block Style
  ...ListKit,
  ...AlignKit,
  ...LineHeightKit,
  ...FormattingKit,
  ...FormatPainterKit,

  // Collaboration
  ...SuggestionKit,

  // Editing
  ...SlashKit,
  ...AutoformatKit,
  ...DndKit,
  ...EmojiKit,
  ...ExitBreakKit,
  TrailingBlockPlugin,

  // Parsers
  HtmlPlugin,
  HistoryPlugin,
  WordPastePlugin,
  MarkdownPlugin.configure({
    initialState: {
      remarkPlugins: [
        remarkMath,
        remarkGfm,
        remarkCjkFriendly,
        remarkCjkFriendlyGfmStrikethrough,
      ],
    },
  }),

  // UI
  ...BlockPlaceholderKit,
  ...FixedToolbarKit,
  ...FloatingToolbarKit,
] as const;
