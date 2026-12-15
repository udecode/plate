import { definePlugin, escapeHtmlText, type Path } from '../../core';

export const MathPlugin = definePlugin({
  commands: ({ editor }) => {
    const ed = editor;
    return {
      insertEquation: (index: number, tex: string) => {
        ed.tx((tx) => {
          tx.insertNodes([], index, [
            { children: [{ text: '' }], tex, type: 'equation' },
          ]);
        });
      },
      updateEquation: (path: Path, tex: string) => {
        ed.tx((tx) => {
          tx.setNodeProps(path, { tex });
        });
      },
    };
  },
  dom: {
    element: (el) => ({
      attrs: {
        'data-tex': typeof el.tex === 'string' ? el.tex : '',
      },
      foreignSurface: 'foreign-widget',
      tag: 'div',
      void: true,
      widget: true,
    }),
  },
  key: 'equation',
  node: { type: 'equation', void: true },
  renderStatic: (node) => {
    const { tex } = node as Record<string, unknown>;
    return `<div data-equation="true">${escapeHtmlText(typeof tex === 'string' ? tex : '')}</div>`;
  },
});
