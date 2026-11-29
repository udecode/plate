import {
  BaseBlockquotePlugin,
  BaseHeadingPlugin,
  BaseListPlugin,
  defineCommand,
  SelectionApi,
  type Element,
  type ListType,
} from 'platejs';
import type { Editor } from 'platejs/react';

export type LeafFormat = `heading-${1 | 2 | 3 | 4 | 5 | 6}` | ListType | 'text';

const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;

export const readBlocks = (
  editor: Editor,
  mode: 'highest' | 'lowest' = 'highest'
): ReturnType<Editor['read']['nodes']['blocks']> => {
  const selection = editor.read.selection();

  if (
    !selection ||
    (SelectionApi.isText(selection) &&
      !editor.read.selection.isValid(selection))
  ) {
    return [];
  }

  return editor.read.nodes.blocks({ mode });
};

export const getLeafFormat = (editor: Editor, node: Element): LeafFormat => {
  const list = editor.plugin(BaseListPlugin);

  if (list.installed && node.listType) {
    if (node.listType === 'numbered') return 'numbered';
    if (node.listType === 'task') return 'task';

    return 'bulleted';
  }

  const heading = editor.plugin(BaseHeadingPlugin);
  const level = heading.installed ? heading.read.level(node) : undefined;

  return level === undefined ? 'text' : `heading-${level}`;
};

export const isLeafFormatActive = (editor: Editor, value: LeafFormat) => {
  const entries = readBlocks(editor, 'lowest');

  return (
    entries.length > 0 &&
    entries.every(([node]) => getLeafFormat(editor, node) === value)
  );
};

export const turnIntoList = defineCommand<Readonly<{ type: ListType }>, Editor>(
  'turn-into:list',
  {
    build: ({ input: { type }, state }) => {
      let applied = false;
      const result = state.transaction((tx) => {
        const selection = tx.selection();

        if (!selection) return;

        const root = SelectionApi.root(selection);
        const [first, ...rest] = tx.nodes
          .blocks({ mode: 'lowest' })
          .map(([, path]) => path);

        if (
          first &&
          !tx.blocks.reset({
            at: SelectionApi.nodes([first, ...rest], {
              mode: 'block',
              ...(root ? { root } : {}),
            }),
            unset: ['level'],
          })
        ) {
          return;
        }
        applied = tx.plugin(BaseListPlugin).set({ type });
      });

      return applied ? result : false;
    },
    locate: false,
  }
);

export const setLeafFormat = (
  editor: Editor,
  format: LeafFormat,
  { skipIfActive = false }: { skipIfActive?: boolean } = {}
) => {
  if (editor.read.view.isReadOnly()) return;

  if (format === 'text') {
    if (
      skipIfActive &&
      isLeafFormatActive(editor, 'text') &&
      readBlocks(editor, 'lowest').every(([node]) => node.level === undefined)
    ) {
      return;
    }

    editor.update((tx) => {
      if (!tx.blocks.reset({ unset: ['level'] })) return;
      if (editor.plugin(BaseListPlugin).installed) {
        tx.plugin(BaseListPlugin).clear();
      }
    });

    return;
  }

  if (format.startsWith('heading-')) {
    const heading = editor.plugin(BaseHeadingPlugin);
    const level = Number(format.slice('heading-'.length)) as
      | 1
      | 2
      | 3
      | 4
      | 5
      | 6;

    if (
      !heading.installed ||
      (skipIfActive && isLeafFormatActive(editor, format))
    ) {
      return;
    }

    editor.update((tx) => {
      if (!tx.plugin(BaseHeadingPlugin).setLevel(level)) return;
      if (editor.plugin(BaseListPlugin).installed) {
        tx.plugin(BaseListPlugin).clear();
      }
    });

    return;
  }

  if (!editor.plugin(BaseListPlugin).installed) return;

  editor.update.command(turnIntoList, { type: format as ListType });
};

export const getRefusedLeafFormats = (editor: Editor): LeafFormat[] => {
  const heading = editor.plugin(BaseHeadingPlugin);

  if (!heading.installed) return [];

  const refused: LeafFormat[] = [];

  for (const level of HEADING_LEVELS) {
    if (!heading.read.canSetLevel(level)) {
      refused.push(`heading-${level}`);
    }
  }

  return refused;
};

export const toggleBlockquote = (editor: Editor) => {
  editor.update((tx) => {
    if (
      tx.plugin(BaseBlockquotePlugin).toggle() &&
      editor.plugin(BaseListPlugin).installed
    ) {
      tx.plugin(BaseListPlugin).clear();
    }
  });
};
