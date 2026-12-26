import {
  type Editor,
  type ElementNode,
  ListPlugin,
  type Path,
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
    ListPlugin.configure({
      targetPlugins,
    }),
    provide(injectFacet, {
      inject: {
        isElement: true,
        nodeProps: {
          nodeKey: 'listType',
          query: ({
            editor,
            nodeProps,
          }: {
            editor: Editor;
            nodeProps: { readonly element?: ElementNode };
          }) =>
            !!nodeProps.element && drawsBulletOnRoot(editor, nodeProps.element),
          transformProps: ({
            editor,
            element,
            path,
            props,
          }: {
            editor: Editor;
            element?: ElementNode;
            path?: Path;
            props: Readonly<Record<string, unknown>> & {
              readonly style?: Readonly<Record<string, unknown>>;
            };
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
      pluginKey: ListPlugin.key,
      targetPlugins,
    }),
    provide(slotFacet, {
      component: createBlockListStatic(checkmark),
      name: 'wrapNodeChildren',
      pluginKey: ListPlugin.key,
    }),
  ];
}

export const BaseListKit = createBaseListKit();
