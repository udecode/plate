import React, {
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
} from 'react';

import { ElementContext } from '../context';
import {
  isPliteNodeRefCallback,
  usePliteNodeKeyDOMValue,
  usePliteNodeRef,
} from '../hooks/use-plite-node-ref';
import { recordPliteReactRender } from '../render-profiler';
import { getPliteElementShellAttributes } from '../shell-runtime';

type IntrinsicTag = keyof HTMLElementTagNameMap;

type PliteElementComponentProps = HTMLAttributes<HTMLElement> & {
  ref?: Ref<HTMLElement>;
};

const assignRef = (
  ref: Ref<HTMLElement> | undefined,
  node: HTMLElement | null
) => {
  if (typeof ref === 'function') {
    ref(node);
    return;
  }

  if (ref) {
    ref.current = node;
  }
};

type EditorElementProps = Omit<HTMLAttributes<HTMLElement>, 'children'> & {
  as?: IntrinsicTag;
  children?: ReactNode;
  isInline?: boolean;
  isVoid?: boolean;
  ref?: Ref<HTMLElement>;
};

const EditorElementShell = ({
  as = 'div',
  children,
  id,
  isInline = false,
  isVoid = false,
  nodeKey,
  nodeKeyDOMValue,
  ref,
  ...domProps
}: EditorElementProps & {
  nodeKey?: string | null;
  nodeKeyDOMValue?: string;
}) => {
  const Component = as as ElementType<PliteElementComponentProps>;

  recordPliteReactRender({ id, kind: 'element', nodeKey });

  return (
    <Component
      {...domProps}
      {...(nodeKeyDOMValue !== undefined
        ? { 'data-editor-node-key': nodeKeyDOMValue }
        : undefined)}
      {...getPliteElementShellAttributes({ isInline, isVoid })}
      id={id}
      ref={ref}
    >
      {children}
    </Component>
  );
};

const EditorElementStandalone = ({ ref, ...props }: EditorElementProps) => {
  const element = useContext(ElementContext);
  const nodeKey = element?.nodeKey ?? null;
  const nodeKeyDOMValue = usePliteNodeKeyDOMValue(nodeKey);
  const boundRef = usePliteNodeRef(nodeKey, {
    editorNode: element?.element ?? null,
  });
  const combinedRef = useCallback(
    (node: HTMLElement | null) => {
      boundRef(node);
      assignRef(ref, node);
    },
    [boundRef, ref]
  );

  return (
    <EditorElementShell
      {...props}
      nodeKey={nodeKey}
      nodeKeyDOMValue={nodeKeyDOMValue}
      ref={ref ? combinedRef : boundRef}
    />
  );
};

/**
 * Render a Plite element DOM shell bound to the current element runtime.
 *
 * Use this primitive when building custom element shells that still need Plite
 * DOM attributes, path/runtime metadata, and node-ref binding.
 */
export const EditorElement = ({ ref, ...rest }: EditorElementProps) =>
  // oxlint-disable-next-line react/refs -- [P0 behavior-boundary] WeakSet identity check on a callback ref never reads .current.
  typeof ref === 'function' && isPliteNodeRefCallback(ref) ? (
    <EditorElementShell
      {...rest}
      nodeKey={
        (rest as Record<string, unknown>)['data-editor-node-key'] as
          | string
          | null
          | undefined
      }
      ref={ref}
    />
  ) : (
    <EditorElementStandalone {...rest} ref={ref} />
  );
