import { RangeApi } from 'platejs';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  type RenderLeafProps,
  EditorRoot,
  useEditor,
  useEditorFocused,
  useEditorSelector,
  useCreateEditor,
  useSelectionGeometry,
} from 'platejs/react';
import {
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useRef,
} from 'react';

import { Button, Icon, Menu, Portal } from './components';
import type { CustomTextKey, CustomValue } from './custom-types.d';
import { isMarkActive, toggleMark } from './mark-utils';

const HoveringMenuExample = () => {
  const initialValue: CustomValue = [
    {
      type: 'paragraph',
      children: [
        {
          text: 'This example shows how you can make a hovering menu appear above your content, which you can use to make text ',
        },
        { text: 'bold', bold: true },
        { text: ', ' },
        { text: 'italic', italic: true },
        { text: ', or anything else you might want to do!' },
      ],
    },
    {
      type: 'paragraph',
      children: [
        { text: 'Try it out yourself! Just ' },
        {
          text: 'select any piece of text and the menu will appear',
          bold: true,
        },
        { text: '.' },
      ],
    },
  ];
  const editableRef = useRef<HTMLDivElement | null>(null);
  const editor = useCreateEditor({
    plugins: [history()],
    initialValue,
  });

  return (
    <EditorRoot editor={editor}>
      <HoveringToolbar editableRef={editableRef} />
      <EditorContent
        ref={editableRef}
        onDOMBeforeInput={(event) => {
          switch (event.inputType) {
            case 'formatBold': {
              toggleMark(editor, 'bold');
              return true;
            }
            case 'formatItalic': {
              toggleMark(editor, 'italic');
              return true;
            }
            case 'formatUnderline': {
              toggleMark(editor, 'underline');
              return true;
            }
          }

          return undefined;
        }}
        placeholder="Enter some text..."
        stages={[registryWidgetAdapter({ renderLeaf: Leaf })]}
      />
    </EditorRoot>
  );
};

const Leaf = ({
  attributes,
  children: initialChildren,
  leaf,
}: RenderLeafProps) => {
  let children = initialChildren;
  if (leaf.bold) {
    children = <strong>{children}</strong>;
  }

  if (leaf.italic) {
    children = <em>{children}</em>;
  }

  if (leaf.underline) {
    children = <u>{children}</u>;
  }

  return <span {...attributes}>{children}</span>;
};

const HoveringToolbar = ({
  editableRef,
}: {
  editableRef: RefObject<HTMLDivElement | null>;
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const editor = useEditor();
  const inFocus = useEditorFocused();
  const selection = useEditorSelector((current) => current.read.selection(), {
    dependsOn: ['selection', 'document'],
  });
  const geometry = useSelectionGeometry({ editableRef });

  useEffect(() => {
    const el = ref.current;

    if (!el) {
      return;
    }

    if (
      !selection ||
      !inFocus ||
      RangeApi.isCollapsed(selection) ||
      editor.read.text.string(selection) === '' ||
      !geometry?.visible
    ) {
      el.removeAttribute('style');
      return;
    }

    const rect = geometry.visible.boundingRect;
    el.style.opacity = '1';
    el.style.top = `${rect.top + window.pageYOffset - el.offsetHeight}px`;
    el.style.left = `${
      rect.left + window.pageXOffset - el.offsetWidth / 2 + rect.width / 2
    }px`;
  }, [editor, geometry, inFocus, selection]);

  return (
    <Portal>
      <Menu
        className="editor-hovering-toolbar-menu"
        onMouseDown={(e: MouseEvent) => {
          // prevent toolbar from taking focus away from editor
          e.preventDefault();
        }}
        ref={ref}
      >
        <FormatButton format="bold" icon="format_bold" />
        <FormatButton format="italic" icon="format_italic" />
        <FormatButton format="underline" icon="format_underlined" />
      </Menu>
    </Portal>
  );
};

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

const FormatButton = ({
  format,
  icon,
}: {
  format: CustomTextKey;
  icon: string;
}) => {
  const editor = useEditor();
  const active = useEditorSelector((innerEditor) =>
    isMarkActive(innerEditor, format)
  );
  const runCommand = () => {
    toggleMark(editor, format);
  };

  return (
    <Button
      active={active}
      data-test-id={`hovering-toolbar-button-${format}`}
      onClick={(event) => {
        handleToolbarButtonClick(event, runCommand);
      }}
      onPointerDown={(event) => {
        handleToolbarButtonPointerDown(event, runCommand);
      }}
      reversed
    >
      <Icon>{icon}</Icon>
    </Button>
  );
};

export default HoveringMenuExample;
