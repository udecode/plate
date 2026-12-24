import { parseAsStringLiteral, useQueryState } from 'nuqs';
import {
  definePlugin,
  type Descendant,
  editorCommands,
  type ElementNode,
  isElementNode,
  pointEquals,
  rangeIsCollapsed,
  nodesSet,
  selectionSet,
  nodesFind,
  pointsStart,
  selectionGet,
} from 'platejs';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  type RenderElementProps,
  EditorRoot,
  useEditor,
  useCreateEditor,
} from 'platejs/react';
import type { ChangeEvent } from 'react';

import { cn } from '@/utils/cn';

import type {
  CheckListItemElement as CheckListItemType,
  ParagraphElement as ParagraphElementType,
} from './custom-types.d';
import { replaceQueryOptions } from './query-controls';
import { paragraphDOM } from './rich-text-dom';

const checklistExampleCases = ['default', 'leading-item'] as const;

type ChecklistExampleCase = (typeof checklistExampleCases)[number];

const createInitialValue = (
  exampleCase: ChecklistExampleCase
): Array<CheckListItemType | ParagraphElementType> => {
  if (exampleCase === 'leading-item') {
    return [
      {
        type: 'check-list-item',
        checked: false,
        children: [{ text: 'Start here.' }],
      },
      {
        type: 'check-list-item',
        checked: true,
        children: [{ text: 'Keep going.' }],
      },
      {
        type: 'paragraph',
        children: [{ text: 'Finish here.' }],
      },
    ];
  }

  return [
    {
      type: 'paragraph',
      children: [
        {
          text: 'With Plite you can build complex block types that have their own embedded content and behaviors, like rendering checkboxes inside check list items!',
        },
      ],
    },
    {
      type: 'check-list-item',
      checked: true,
      children: [{ text: 'Slide to the left.' }],
    },
    {
      type: 'check-list-item',
      checked: true,
      children: [{ text: 'Slide to the right.' }],
    },
    {
      type: 'check-list-item',
      checked: false,
      children: [{ text: 'Criss-cross.' }],
    },
    {
      type: 'check-list-item',
      checked: true,
      children: [{ text: 'Criss-cross!' }],
    },
    {
      type: 'check-list-item',
      checked: false,
      children: [{ text: 'Cha cha real smooth…' }],
    },
    {
      type: 'check-list-item',
      checked: false,
      children: [{ text: "Let's go to work!" }],
    },
    {
      type: 'paragraph',
      children: [{ text: 'Try it out for yourself!' }],
    },
  ];
};

const CheckListsExample = () => {
  const [exampleCase] = useQueryState(
    'case',
    parseAsStringLiteral(checklistExampleCases)
      .withDefault('default')
      .withOptions(replaceQueryOptions)
  );

  return <CheckListsEditor exampleCase={exampleCase} key={exampleCase} />;
};

const CheckListsEditor = ({
  exampleCase,
}: {
  exampleCase: ChecklistExampleCase;
}) => {
  const editor = useCreateEditor({
    plugins: [history(), checklist()],
    initialValue: createInitialValue(exampleCase),
  });

  return (
    <EditorRoot editor={editor}>
      <EditorContent
        autoFocus
        placeholder="Get to work…"
        domSpec={paragraphDOM}
        stages={[
          registryWidgetAdapter({
            components: { 'check-list-item': CheckListItemElement },
          }),
        ]}
        spellCheck
      />
    </EditorRoot>
  );
};

const checklist = () =>
  definePlugin('checklists', {
    commands: ({ handle }) => [
      handle(editorCommands.delete, ({ input, state }) => {
        if (input.direction !== 'backward') return false;

        const selection = selectionGet(state);

        if (selection && rangeIsCollapsed(selection)) {
          const match = nodesFind(state, {
            match: (n) => isElementNode(n) && n.type === 'check-list-item',
          });

          if (match) {
            const [, path] = match;
            const start = pointsStart(state, path);

            if (start && pointEquals(selection.anchor, start)) {
              return state.transaction((tx) => {
                nodesSet(
                  tx,
                  { type: 'paragraph' } satisfies Partial<ElementNode>,
                  {
                    match: (n: Descendant) =>
                      isElementNode(n) && n.type === 'check-list-item',
                  }
                );
                selectionSet(tx, start);
              });
            }
          }
        }

        return false;
      }),
    ],
  });

const CheckListItemElement = ({
  attributes,
  children,
  element,
}: RenderElementProps<CheckListItemType>) => {
  const { checked } = element;
  const editor = useEditor();
  return (
    <div {...attributes} className="editor-check-lists-item">
      <span className="editor-check-lists-checkbox" contentEditable={false}>
        <input
          checked={checked}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            editor.update({ history: 'new-batch' }, (tx) => {
              nodesSet(tx, { checked: event.target.checked }, { at: element });
            });
          }}
          type="checkbox"
        />
      </span>
      <span
        className={cn('editor-check-lists-content', checked && 'is-checked')}
      >
        {children}
      </span>
    </div>
  );
};

export default CheckListsExample;
