import { TextAlignPlugin } from 'platejs';
import { HtmlPlugin } from 'platejs/html';
import { UploadPlugin } from 'platejs/upload';

import { alignConfig } from './align-config';
import { BaseBasicBlocksKit } from './basic-blocks-spec';
import { BaseBasicMarksKit, BaseFontKit } from './basic-marks-spec';
import { BaseCalloutKit } from './callout-shell';
import { BaseCodeBlockKit } from './code-block-shell';
import { BaseColumnKit } from './column-shell';
import { BaseDateKit } from './date-shell';
import { BaseDetailsKit } from './details-shell';
import { BaseFootnoteKit } from './footnote-shell';
import { LineHeightKit } from './line-height';
import { BaseLinkKit } from './link-shell';
import { BaseListKit } from './list-shell';
import { MarkdownKit } from './markdown';
import { BaseMathKit } from './math-shell';
import { BaseMediaKit } from './media-shell';
import { BaseMentionKit } from './mention-shell';
import { BaseTableKit } from './table-shell';
import { BaseTocKit } from './toc-shell';

export const BaseEditorKit = [
  HtmlPlugin,
  ...BaseBasicBlocksKit,
  ...BaseCodeBlockKit,
  ...BaseTableKit,
  ...BaseDetailsKit,
  ...BaseTocKit,
  ...BaseMediaKit,
  // Pending uploads have no published content.
  UploadPlugin.configure({ component: () => null }),
  ...BaseCalloutKit,
  ...BaseColumnKit,
  ...BaseMathKit,
  ...BaseDateKit,
  ...BaseLinkKit,
  ...BaseMentionKit,
  ...BaseFootnoteKit,
  ...BaseBasicMarksKit,
  ...BaseFontKit,
  ...BaseListKit,
  TextAlignPlugin.configure(alignConfig),
  ...LineHeightKit,
  ...MarkdownKit,
] as const;
