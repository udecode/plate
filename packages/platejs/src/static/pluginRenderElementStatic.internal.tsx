import React from 'react';

import { type DOMElementSpec, withDocumentViewRead } from '../facade';
import { failInvariant } from '../internal/failInvariant';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../internal/plugin/compilePlateModel';
import { getDefaultElementTag } from '../internal/plugin/defaultElementTag';
import { isValidDOMElementSpec } from '../internal/plugin/domSpec.internal';
import { isEditOnly } from '../internal/plugin/isEditOnlyDisabled';
import type {
  AnyBasePluginPortal,
  AnyPluginBase,
  Editor,
  RenderElementProps,
} from '../lib';
import {
  createPluginContext,
  materializePlatePluginContext,
} from '../lib/plugin/createPluginContext.internal';
import { EditorElement } from './components/plite-nodes';
import {
  getStaticDomSpec,
  getStaticElementComponent,
  getStaticSlot,
} from './internal/staticPresentation';
import { applyDOMElementSpecToReact } from './utils/domSpecReact.internal';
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
    const pluginContext = materializePlatePluginContext(
      createPluginContext(editor, innerPlugin) as unknown as Record<
        string,
        unknown
      >
    );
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
      plugin,
      props: nodeProps as any,
    });

    getPlateRuntime(editor).pluginCache.slots.wrapNodeChildren.forEach(
      (name) => {
        const wrapperPlugin =
          getCompiledPlatePlugin(editor, name) ??
          failInvariant('Expected value to be defined');
        const wrapperContext = materializePlatePluginContext(
          createPluginContext(editor, wrapperPlugin) as unknown as Record<
            string,
            unknown
          >
        );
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

    const fallbackTag =
      typeof nodeComponent === 'string'
        ? nodeComponent
        : getDefaultElementTag(nodeProps.attributes);
    const staticDomSpec =
      !isRenderEditOnly && !Component
        ? getStaticDomSpec(editor, plugin)
        : undefined;
    const rawDomSpec = staticDomSpec
      ? (staticDomSpec({
          editor,
          element: nodeProps.element,
          isInline: Boolean(
            (nodeProps.attributes as { 'data-editor-inline'?: boolean })[
              'data-editor-inline'
            ]
          ),
          isVoid: Boolean(
            (nodeProps.attributes as { 'data-editor-void'?: boolean })[
              'data-editor-void'
            ]
          ),
        }) as DOMElementSpec | null)
      : null;
    const resolvedDomSpec =
      rawDomSpec && isValidDOMElementSpec(rawDomSpec)
        ? applyDOMElementSpecToReact({
            attributes: nodeProps.attributes,
            children,
            fallbackTag,
            spec: rawDomSpec,
          })
        : null;
    const effectiveNodeProps = resolvedDomSpec
      ? {
          ...nodeProps,
          attributes:
            resolvedDomSpec.attributes as unknown as RenderElementProps['attributes'],
        }
      : nodeProps;
    const effectiveChildren = resolvedDomSpec?.children ?? children;
    const tag = Component ? Component : (resolvedDomSpec?.tag ?? fallbackTag);
    const defaultProps = typeof tag === 'string' ? { as: tag } : {};

    let renderedNode: React.ReactNode = (
      <Element {...defaultProps} {...effectiveNodeProps}>
        {effectiveChildren}
        {isRenderEditOnly
          ? renderFallbackContentRoots(
              editor,
              effectiveNodeProps.element,
              effectiveNodeProps.slots
            )
          : null}

        {renderStaticAfterNodeChildren(editor, {
          ...defaultProps,
          ...effectiveNodeProps,
        })}
      </Element>
    );

    getPlateRuntime(editor).pluginCache.slots.wrapNode.forEach((name) => {
      const wrapperPlugin =
        getCompiledPlatePlugin(editor, name) ??
        failInvariant('Expected value to be defined');
      const wrapperContext = materializePlatePluginContext(
        createPluginContext(editor, wrapperPlugin) as unknown as Record<
          string,
          unknown
        >
      );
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
