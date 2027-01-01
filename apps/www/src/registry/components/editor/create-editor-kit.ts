import { HistoryPlugin, type Plugin, TrailingBlockPlugin } from 'platejs';
import { WordPastePlugin } from 'platejs/docx/paste';
import { HtmlPlugin } from 'platejs/html';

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
import { MarkdownKit } from './markdown';
import { MathKit } from './math';
import { MentionKit } from './mention';
import { SlashKit } from './slash-kit';
import { SuggestionKit } from './suggestion';
import { TableKit } from './table';
import { TocKit } from './toc';
import { UploadKit } from './upload';

export function createEditorKit<
  const AI extends readonly Plugin[],
  const Media extends readonly Plugin[],
>(ai: AI, media: Media) {
  return [
    ...ai,
    ...BlockMenuKit,

    // Elements
    ...BasicBlocksKit,
    ...CodeBlockKit,
    ...TableKit,
    ...DetailsKit,
    ...TocKit,
    ...media,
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
    ...MarkdownKit,

    // UI
    ...BlockPlaceholderKit,
    ...FixedToolbarKit,
    ...FloatingToolbarKit,
  ] as const;
}
