'use client';

import {
  BaselineIcon,
  BoldIcon,
  Code2Icon,
  HighlighterIcon,
  ItalicIcon,
  KeyboardIcon,
  PaintBucketIcon,
  StrikethroughIcon,
  SubscriptIcon,
  SuperscriptIcon,
  UnderlineIcon,
} from 'lucide-react';
import { isEditorViewing, provide, slotFacet } from 'platejs';
import {
  BaseAudioPlugin,
  BaseFilePlugin,
  BaseImagePlugin,
  BaseVideoPlugin,
} from 'platejs/media';
import {
  BoldPlugin,
  CodePlugin,
  definePlugin,
  FontBackgroundColorPlugin,
  FontColorPlugin,
  HighlightPlugin,
  ItalicPlugin,
  KbdPlugin,
  ScriptPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
  useEditorReadOnly,
  useEditorSelector,
  EditorProvider,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import { ToolbarGroup } from '@/registry/components/editor/toolbar';

import { AIToolbarButton, AIToolbarIcon } from './ai-toolbar-button';
import { AlignToolbarButton } from './align-toolbar-button';
import { ClearFormattingToolbarButton } from './clear-formatting-toolbar-button';
import {
  AllCommentsButton,
  CommentToolbarButton,
} from './comment-toolbar-button';
import { DetailsToolbarButton } from './details-toolbar-button';
import { EmojiToolbarButton } from './emoji-toolbar-button';
import { FindToolbarButton } from './find';
import { FixedToolbar, FixedToolbarPage } from './fixed-toolbar';
import {
  DEFAULT_BACKGROUND_COLORS,
  DEFAULT_COLORS,
  FontColorToolbarButton,
} from './font-color-toolbar-button';
import { FontFamilyToolbarButton } from './font-family-toolbar-button';
import { FontSizeToolbarButton } from './font-size-toolbar-button';
import { FormatPainterToolbarButton } from './format-painter-toolbar-button';
import { RedoToolbarButton, UndoToolbarButton } from './history-toolbar-button';
import {
  IndentToolbarButton,
  OutdentToolbarButton,
} from './indent-toolbar-button';
import { InsertToolbarButton } from './insert-toolbar-button';
import { LineHeightToolbarButton } from './line-height-toolbar-button';
import { LinkToolbarButton } from './link-toolbar-button';
import {
  BulletedListToolbarButton,
  NumberedListToolbarButton,
  TodoListToolbarButton,
} from './list-toolbar-button';
import { MarkToolbarButton } from './mark-toolbar-button';
import { MediaToolbarButton } from './media-toolbar-button';
import { ModeToolbarButton } from './mode-toolbar-button';
import { TableToolbarButton } from './table-toolbar-button';
import { TurnIntoToolbarButton } from './turn-into-toolbar-button';

export function FixedToolbarButtons({
  children,
  trailing,
}: {
  children?: React.ReactNode;
  trailing?: React.ReactNode;
} = {}) {
  const editor = useEditor();
  const page = React.useContext(FixedToolbarPage) ?? editor;
  const viewing = useEditorSelector(
    page,
    (current) => isEditorViewing(current),
    { dependsOn: 'readOnly' }
  );
  const readOnly = useEditorReadOnly();

  return (
    <>
      <ToolbarGroup>
        {!viewing && (
          <>
            <UndoToolbarButton editor={page} />
            <RedoToolbarButton editor={page} />
          </>
        )}
        <FindToolbarButton />
      </ToolbarGroup>

      {!readOnly && (
        <>
          <ToolbarGroup>
            <AIToolbarButton tooltip="AI commands">
              <AIToolbarIcon />
            </AIToolbarButton>
          </ToolbarGroup>

          {children}

          <ToolbarGroup>
            <InsertToolbarButton />
            <TurnIntoToolbarButton />
          </ToolbarGroup>

          <ToolbarGroup>
            <MarkToolbarButton plugin={BoldPlugin} tooltip="Bold">
              <BoldIcon />
            </MarkToolbarButton>

            <MarkToolbarButton plugin={ItalicPlugin} tooltip="Italic">
              <ItalicIcon />
            </MarkToolbarButton>

            <MarkToolbarButton plugin={UnderlinePlugin} tooltip="Underline">
              <UnderlineIcon />
            </MarkToolbarButton>

            <MarkToolbarButton
              plugin={StrikethroughPlugin}
              tooltip="Strikethrough"
            >
              <StrikethroughIcon />
            </MarkToolbarButton>

            <MarkToolbarButton plugin={CodePlugin} tooltip="Code">
              <Code2Icon />
            </MarkToolbarButton>

            <FontColorToolbarButton
              colors={DEFAULT_COLORS}
              plugin={FontColorPlugin}
              tooltip="Text color"
            >
              <BaselineIcon />
            </FontColorToolbarButton>

            <FontColorToolbarButton
              colors={DEFAULT_BACKGROUND_COLORS}
              plugin={FontBackgroundColorPlugin}
              tooltip="Background color"
            >
              <PaintBucketIcon />
            </FontColorToolbarButton>
          </ToolbarGroup>

          <ToolbarGroup>
            <FontFamilyToolbarButton />
            <FontSizeToolbarButton />
          </ToolbarGroup>

          <ToolbarGroup>
            <AlignToolbarButton />
            <ClearFormattingToolbarButton />
            <FormatPainterToolbarButton />

            <NumberedListToolbarButton />
            <BulletedListToolbarButton />
            <TodoListToolbarButton />
            <DetailsToolbarButton />
          </ToolbarGroup>

          <ToolbarGroup>
            <LinkToolbarButton />
            <TableToolbarButton />
            <EmojiToolbarButton />
          </ToolbarGroup>

          <ToolbarGroup>
            <MediaToolbarButton plugin={BaseImagePlugin} />
            <MediaToolbarButton plugin={BaseVideoPlugin} />
            <MediaToolbarButton plugin={BaseAudioPlugin} />
            <MediaToolbarButton plugin={BaseFilePlugin} />
          </ToolbarGroup>

          <ToolbarGroup>
            <LineHeightToolbarButton />
            <OutdentToolbarButton />
            <IndentToolbarButton />
          </ToolbarGroup>

          <ToolbarGroup>
            <MarkToolbarButton plugin={KbdPlugin} tooltip="Keyboard input">
              <KeyboardIcon />
            </MarkToolbarButton>

            <MarkToolbarButton
              plugin={ScriptPlugin}
              tooltip="Superscript"
              value="sup"
            >
              <SuperscriptIcon />
            </MarkToolbarButton>

            <MarkToolbarButton
              plugin={ScriptPlugin}
              tooltip="Subscript"
              value="sub"
            >
              <SubscriptIcon />
            </MarkToolbarButton>
          </ToolbarGroup>
        </>
      )}

      <div className="grow group-data-[overflow=true]/fixed-toolbar:hidden" />

      <ToolbarGroup>
        {!readOnly && (
          <MarkToolbarButton plugin={HighlightPlugin} tooltip="Highlight">
            <HighlighterIcon />
          </MarkToolbarButton>
        )}
        <CommentToolbarButton />
        <AllCommentsButton />
      </ToolbarGroup>

      <ToolbarGroup>
        <EditorProvider editor={page}>
          <ModeToolbarButton />
        </EditorProvider>
        {trailing}
      </ToolbarGroup>
    </>
  );
}

export const FixedToolbarPlugin = definePlugin({
  key: 'fixedToolbar',
  build() {
    return [
      provide(slotFacet, {
        component: () => (
          <FixedToolbar>
            <FixedToolbarButtons />
          </FixedToolbar>
        ),
        name: 'beforeContainer',
        pluginKey: 'fixedToolbar',
      }),
    ];
  },
});

export const FixedToolbarKit = [FixedToolbarPlugin] as const;
