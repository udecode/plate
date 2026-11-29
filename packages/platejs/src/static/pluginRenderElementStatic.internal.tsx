import React from 'react';

import { withDocumentViewRead } from '../facade';
import { failInvariant } from '../internal/failInvariant';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../internal/plugin/compilePlateModel';
import { getDefaultElementTag } from '../internal/plugin/defaultElementTag';
import { isEditOnly } from '../internal/plugin/isEditOnlyDisabled';
import type {
  AnyBasePluginPortal,
  AnyPluginBase,
  Editor,
  RenderElementProps,
} from '../lib';
import { createPluginContext } from '../lib/plugin/createPluginContext.internal';
import { EditorElement } from './components/plite-nodes';
import {
  getStaticElementComponent,
  getStaticSlot,
} from './internal/staticPresentation';
import { renderFallbackContentRoots } from './utils/fallbackContentRoots.internal';
import { getRenderNodeStaticProps } from './utils/getRenderNodeStaticProps.internal';

export type PliteRenderElement = (
  props: RenderElementProps
) => React.ReactNode | undefined;

type GuardedSlotWrapperProps = {
  editor: Editor;
  slotProps: Record<string, unknown>;
};

const guardedSlotWrappers = new WeakMap<
  (...args: any[]) => React.ReactNode,
  React.ComponentType<GuardedSlotWrapperProps>
>();

const getGuardedSlotWrapper = (
  slot: (...args: any[]) => React.ReactNode
): React.ComponentType<GuardedSlotWrapperProps> => {
  const existing = guardedSlotWrappers.get(slot);

  if (existing) return existing;

  function StaticAfterNodeChildrenSlot({
    editor,
    slotProps,
  }: GuardedSlotWrapperProps) {
    return withDocumentViewRead(editor, () => slot(slotProps));
  }

  guardedSlotWrappers.set(slot, StaticAfterNodeChildrenSlot);

  return StaticAfterNodeChildrenSlot;
};

export const renderStaticAfterNodeChildren = (editor: Editor, props: object) =>
  getPlateRuntime(editor).pluginCache.slots.afterNodeChildren.map((name) => {
    const innerPlugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    const slot = getStaticSlot(editor, innerPlugin, 'afterNodeChildren');

    if (!slot) return null;
    const pluginContext = createPluginContext(editor, innerPlugin);
    const slotProps = { ...props, ...pluginContext };

    if (typeof slot === 'function') {
      const GuardedSlot = getGuardedSlotWrapper(
        slot as (...args: any[]) => React.ReactNode
      );

      return <GuardedSlot key={name} editor={editor} slotProps={slotProps} />;
    }

    const SlotComponent = slot as React.ComponentType<any>;

    return <SlotComponent key={name} {...slotProps} />;
  });

export const pluginRenderElementStatic = (
  editor: Editor,
  plugin: AnyBasePluginPortal | AnyPluginBase
): PliteRenderElement =>
  function render(initialNodeProps) {
    let nodeProps = initialNodeProps;
    const isRenderEditOnly = isEditOnly(true, plugin, 'render');
    const nodeComponent = getStaticElementComponent(editor, plugin);
    const Component =
      nodeComponent && typeof nodeComponent !== 'string'
        ? nodeComponent
        : undefined;
    const Element = Component ?? EditorElement;

    let { children } = nodeProps;

    nodeProps = getRenderNodeStaticProps({
      editor,
      path: nodeProps.path,
      plugin,
      props: nodeProps as any,
    });

    getPlateRuntime(editor).pluginCache.slots.wrapNodeChildren.forEach(
      (name) => {
        const wrapperPlugin =
          getCompiledPlatePlugin(editor, name) ??
          failInvariant('Expected value to be defined');
        const wrapperContext = createPluginContext(editor, wrapperPlugin);
        const renderBelow = getStaticSlot(
          editor,
          wrapperPlugin,
          'wrapNodeChildren'
        );
        const hoc =
          typeof renderBelow === 'function'
            ? Reflect.apply(renderBelow, undefined, [
                {
                  ...nodeProps,
                  ...wrapperContext,
                },
              ])
            : undefined;

        if (typeof hoc === 'function') {
          children = Reflect.apply(hoc, undefined, [
            { ...nodeProps, children },
          ]);
        }
      }
    );

    const tag = nodeComponent ?? getDefaultElementTag(nodeProps.attributes);
    const defaultProps = typeof tag === 'string' ? { as: tag } : {};

    let renderedNode: React.ReactNode = (
      <Element {...defaultProps} {...nodeProps}>
        {children}
        {isRenderEditOnly
          ? renderFallbackContentRoots(
              editor,
              nodeProps.element,
              nodeProps.slots
            )
          : null}

        {renderStaticAfterNodeChildren(editor, {
          ...defaultProps,
          ...nodeProps,
        })}
      </Element>
    );

    getPlateRuntime(editor).pluginCache.slots.wrapNode.forEach((name) => {
      const wrapperPlugin =
        getCompiledPlatePlugin(editor, name) ??
        failInvariant('Expected value to be defined');
      const wrapperContext = createPluginContext(editor, wrapperPlugin);
      const renderAbove = getStaticSlot(editor, wrapperPlugin, 'wrapNode');
      const hoc =
        typeof renderAbove === 'function'
          ? Reflect.apply(renderAbove, undefined, [
              {
                ...nodeProps,
                ...wrapperContext,
              },
            ])
          : undefined;

      if (typeof hoc === 'function') {
        renderedNode = Reflect.apply(hoc, undefined, [
          { ...nodeProps, children: renderedNode },
        ]);
      }
    });

    return renderedNode;
  };
