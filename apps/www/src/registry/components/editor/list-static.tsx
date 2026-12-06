import { BaseListPlugin, PLUGINS } from 'platejs';

import {
  BlockListStatic,
  drawsBulletOnRoot,
} from '@/registry/components/editor/block-list-static';
import { BaseIndentKit } from '@/registry/components/editor/indent-static';

export const BaseListKit = [
  ...BaseIndentKit,
  BaseListPlugin.configure({
    inject: {
      isElement: true,
      nodeProps: {
        nodeKey: 'listType',
        query: ({ editor, nodeProps }) =>
          !!nodeProps.element && drawsBulletOnRoot(editor, nodeProps.element),
        transformProps: ({ editor, element, path, props }) => {
          const marker = element
            ? editor.plugin(BaseListPlugin).read.marker(path ?? element)
            : undefined;

          return {
            ...props,
            'data-list-marker': marker?.label,
            role: 'listitem',
            style: {
              ...props.style,
              display: 'list-item',
              listStyleType: marker?.cssStyle ?? element?.listStyle,
            },
          };
        },
      },
    },
    slots: {
      wrapNodeChildren: BlockListStatic,
    },
    targetPlugins: [
      PLUGINS.paragraph,
      PLUGINS.heading,
      PLUGINS.blockquote,
      PLUGINS.codeBlock,
      PLUGINS.details,
      PLUGINS.image,
      PLUGINS.upload,
    ],
  }),
];
