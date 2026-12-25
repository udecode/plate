'use client';

import { cva } from 'class-variance-authority';
import {
  type Range,
  isTextNode,
  nodesInsert,
  resolveRangeRect,
  selectionSet,
} from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { history } from 'platejs/history';
import { HtmlPlugin } from 'platejs/html';
import {
  PlateView,
  EditorRoot,
  type EditorElementProps,
  nodeViews,
  useCreateEditor,
  useEditorFocused,
  useElementSelected,
} from 'platejs/react';
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { cn } from '@/utils/cn';

import { Portal } from './components';
import { initialMentionValue } from './mentions/fixtures';
import {
  MENTIONS_DOM_SPEC,
  type MentionElement,
  MentionSchema,
  filterMentionCharacters,
  findMentionMatch,
} from './mentions/mention-schema';

const mentionMenuItemVariants = cva('editor-mentions-menu-item', {
  variants: {
    active: {
      false: null,
      true: 'is-active',
    },
  },
});

const mentionVariants = cva('editor-mentions-mention', {
  variants: {
    bold: {
      false: null,
      true: 'is-bold',
    },
    italic: {
      false: null,
      true: 'is-italic',
    },
    selected: {
      false: null,
      true: 'is-selected',
    },
  },
});

const Mention = ({
  attributes,
  element,
}: EditorElementProps<MentionElement>) => {
  const focused = useEditorFocused();
  const selected = useElementSelected();
  const text = isTextNode(element.children[0]) ? element.children[0] : null;
  const character =
    typeof element.character === 'string' ? element.character : '';

  return (
    <span {...attributes}>
      <span
        className={cn(
          mentionVariants({
            bold: Boolean(text?.bold),
            italic: Boolean(text?.italic),
            selected: selected && focused,
          })
        )}
        data-cy={`mention-${character.replace(' ', '-')}`}
      >
        @{character}
      </span>
    </span>
  );
};

const MentionExample = () => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [target, setTarget] = useState<Range | null>(null);
  const [index, setIndex] = useState(0);
  const [search, setSearch] = useState('');
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, history(), PointerPlugin, MentionSchema],
    initialValue: initialMentionValue,
  });
  const insertMention = useCallback(
    (character: string, range?: Range | null) => {
      editor.update((tx) => {
        if (range) {
          selectionSet(tx, range);
        }
        nodesInsert(tx, [
          { type: 'mention', character, children: [{ text: '' }] },
          { text: '' },
        ]);
      });
    },
    [editor]
  );

  const chars = filterMentionCharacters(search);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (target && chars.length > 0) {
        switch (event.key) {
          case 'ArrowDown': {
            const prevIndex = index >= chars.length - 1 ? 0 : index + 1;
            setIndex(prevIndex);
            return true;
          }
          case 'ArrowUp': {
            const nextIndex = index <= 0 ? chars.length - 1 : index - 1;
            setIndex(nextIndex);
            return true;
          }
          case 'Tab':
          case 'Enter': {
            insertMention(chars[index], target);
            setTarget(null);
            return true;
          }
          case 'Escape': {
            setTarget(null);
            return true;
          }
        }
      }

      return undefined;
    },
    [chars, index, insertMention, target]
  );

  useEffect(() => {
    if (target && chars.length > 0 && ref.current) {
      const el = ref.current;
      const rect = resolveRangeRect(editor, target);

      if (!rect) {
        return;
      }

      el.style.top = `${rect.top + window.pageYOffset + 24}px`;
      el.style.left = `${rect.left + window.pageXOffset}px`;
    }
  }, [chars.length, editor, index, search, target]);

  const stages = useMemo(
    () => [nodeViews({ components: { mention: Mention } })],
    []
  );

  return (
    <EditorRoot
      editor={editor}
      onCommit={() => {
        const match = findMentionMatch(editor);

        if (match) {
          setTarget(match.range);
          setSearch(match.search);
          setIndex(0);
          return;
        }

        setTarget(null);
      }}
    >
      <PlateView
        onKeyDown={onKeyDown}
        placeholder="Enter some text..."
        domSpec={MENTIONS_DOM_SPEC}
        features={stages}
      />
      {target && chars.length > 0 && (
        <Portal>
          <div
            className="editor-mentions-menu"
            data-cy="mentions-portal"
            ref={ref}
          >
            {chars.map((char, i) => (
              <button
                className={cn(mentionMenuItemVariants({ active: i === index }))}
                key={char}
                onClick={() => {
                  insertMention(char, target);
                  setTarget(null);
                }}
                onMouseDown={(event) => event.preventDefault()}
                type="button"
              >
                {char}
              </button>
            ))}
          </div>
        </Portal>
      )}
    </EditorRoot>
  );
};

export default MentionExample;
