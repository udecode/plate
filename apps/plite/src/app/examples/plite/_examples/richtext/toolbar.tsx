import { ToggleMark, marksGet } from 'platejs';
import { useEditor, useEditorSelector } from 'platejs/react';
import type { MouseEvent, PointerEvent } from 'react';

import { Button, Icon } from '../components';
import {
  clearRichTextFormatting,
  isBlockActive,
  toggleBlock,
} from './commands';
import {
  type RichTextElementFormat,
  type RichTextTextKey,
  isAlignType,
} from './schema';

const handleToolbarButtonClick = (
  event: MouseEvent<HTMLButtonElement>,
  command: () => void
) => {
  if (event.detail === 0) {
    command();
  }
};

const handleToolbarButtonPointerDown = (
  event: PointerEvent<HTMLButtonElement>,
  command: () => void
) => {
  event.preventDefault();
  command();
};

export const BlockButton = ({
  format,
  icon,
}: {
  format: RichTextElementFormat;
  icon: string;
}) => {
  const editor = useEditor();
  const active = useEditorSelector((innerEditor) =>
    isBlockActive(innerEditor, format, isAlignType(format) ? 'align' : 'type')
  );
  const runCommand = () => {
    toggleBlock(editor, format);
  };
  return (
    <Button
      active={active}
      data-test-id={`block-button-${format}`}
      onClick={(event) => {
        handleToolbarButtonClick(event, runCommand);
      }}
      // iOS WebKit still sends mousedown after a prevented pointerdown, which blurs the editor.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        handleToolbarButtonPointerDown(event, runCommand);
      }}
    >
      <Icon>{icon}</Icon>
    </Button>
  );
};

export const ClearFormattingButton = () => {
  const editor = useEditor();
  const runCommand = () => {
    clearRichTextFormatting(editor);
  };

  return (
    <Button
      data-test-id="clear-formatting-button"
      onClick={(event) => {
        handleToolbarButtonClick(event, runCommand);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        handleToolbarButtonPointerDown(event, runCommand);
      }}
    >
      <Icon>format_clear</Icon>
    </Button>
  );
};

export const MarkButton = ({
  format,
  icon,
}: {
  format: RichTextTextKey;
  icon: string;
}) => {
  const editor = useEditor();
  const active = useEditorSelector(
    (innerEditor2) => marksGet(innerEditor2)?.[format] === true
  );
  const runCommand = () => {
    editor.update((tx) => {
      tx.run(ToggleMark, { key: format });
    });
  };
  return (
    <Button
      active={active}
      data-test-id={`mark-button-${format}`}
      onClick={(event) => {
        handleToolbarButtonClick(event, runCommand);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        handleToolbarButtonPointerDown(event, runCommand);
      }}
    >
      <Icon>{icon}</Icon>
    </Button>
  );
};
