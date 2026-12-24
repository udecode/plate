import {
  BaseListPlugin,
  injectFacet,
  PLUGINS,
  listMarker,
  provide,
  slotFacet,
} from 'platejs';
import type * as React from 'react';

import {
  createBlockListStatic,
  drawsBulletOnRoot,
} from '@/registry/components/editor/block-list-static';
import { BaseIndentKit } from '@/registry/components/editor/indent-static';

export function createBaseListKit(checkmark?: React.ReactNode) {
  const targetPlugins = [
    PLUGINS.paragraph,
    PLUGINS.heading,
    PLUGINS.blockquote,
    PLUGINS.codeBlock,
    PLUGINS.details,
    PLUGINS.image,
    PLUGINS.upload,
  ];

  return [
    ...BaseIndentKit,
    BaseListPlugin.configure({
      targetPlugins,
    }),
    provide(injectFacet, {
      inject: {
        isElement: true,
        nodeProps: {
          nodeKey: 'listType',
          query: ({ editor, nodeProps }: { editor: any; nodeProps: any }) =>
            !!nodeProps.element && drawsBulletOnRoot(editor, nodeProps.element),
          transformProps: ({
            editor,
            element,
            path,
            props,
          }: {
            editor: any;
            element: any;
            path?: any;
            props: any;
          }) => {
            const marker = element
              ? listMarker(editor, path ?? element)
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
      pluginKey: BaseListPlugin.key,
      targetPlugins,
    }),
    provide(slotFacet, {
      component: createBlockListStatic(checkmark),
      name: 'wrapNodeChildren',
      pluginKey: BaseListPlugin.key,
    }),
  ];
}

export const BaseListKit = createBaseListKit();
