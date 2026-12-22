import { SearchIcon } from 'lucide-react';
import { parseAsString, useQueryState } from 'nuqs';
import { isElementNode, isTextNode, nodeFindTextRanges } from 'platejs';
import { history } from 'platejs/history';
import {
  EditorContent,
  type Editor,
  EditorRoot,
  type DecorationSource,
  useCreateEditor,
} from 'platejs/react';
import { memo, useMemo, useState } from 'react';

import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group';

import { Toolbar } from './components';
import type { CustomValue } from './custom-types.d';
import { replaceQueryOptions } from './query-controls';

const initialValue: CustomValue = [
  {
    type: 'paragraph',
    children: [
      {
        text: 'This is editable text that you can search. As you search, it looks for matching strings of text, and adds ',
      },
      { text: 'decorations', bold: true },
      { text: ' to them in realtime.' },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Try it out for yourself by typing in the search box above!',
      },
    ],
  },
];

const SearchHighlightingExample = () => {
  const [query, setQuery] = useQueryState(
    'q',
    parseAsString.withDefault('').withOptions(replaceQueryOptions)
  );
  // nuqs echoes each throttled URL write back into its state after a later
  // render, which resets the box to an older value when typing outruns it.
  const [search, setSearch] = useState(query);
  const editor = useCreateEditor({
    plugins: [history()],
    initialValue,
  });
  const searchSource = useMemo<DecorationSource>(
    () => ({
      id: 'search-highlighting',
      read: ({ entry: [node, path] }) => {
        if (
          !search ||
          !isElementNode(node) ||
          !node.children.every((child) => isTextNode(child))
        ) {
          return [];
        }

        return nodeFindTextRanges(node, search, {
          caseSensitive: false,
        }).map(({ anchor, focus }) => ({
          attributes: {
            className: 'editor-search-highlighting-highlight',
            'data-cy': 'search-highlighted',
          },
          key: `search:${[...path, ...anchor.path].join('.')}:${anchor.offset}`,
          range: {
            anchor: { ...anchor, path: [...path, ...anchor.path] },
            focus: { ...focus, path: [...path, ...focus.path] },
          },
        }));
      },
    }),
    [search]
  );

  return (
    <>
      <Toolbar>
        <InputGroup className="!flex max-w-sm">
          <InputGroupInput
            onChange={(event) => {
              setSearch(event.target.value);
              void setQuery(event.target.value);
            }}
            placeholder="Search the text..."
            type="search"
            value={search}
          />
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
        </InputGroup>
      </Toolbar>
      <SearchHighlightingEditor editor={editor} searchSource={searchSource} />
    </>
  );
};

const SearchHighlightingEditor = memo(
  ({
    editor,
    searchSource,
  }: {
    editor: Editor;
    searchSource: DecorationSource;
  }) => (
    <EditorRoot decorations={[searchSource]} editor={editor}>
      <EditorContent
        id="search-highlighting"
        domSpec={{
          leaf: (marks) => ({
            className: marks.bold
              ? 'editor-search-highlighting-bold'
              : undefined,
          }),
        }}
      />
    </EditorRoot>
  )
);

SearchHighlightingEditor.displayName = 'SearchHighlightingEditor';

export default SearchHighlightingExample;
