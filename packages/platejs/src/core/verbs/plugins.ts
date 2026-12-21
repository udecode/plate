import { isObj, isFunction, asObject, isString } from '../plugin-utils';
import type { CompiledSchema } from '../schema';
import { getTxDraft } from '../tx';
import { assertOpen } from '../tx-operations';
import type { Transaction } from '../tx-types';
import {
  isElementNode,
  type ElementNode,
  type Point,
  type Path,
  type Selection,
  type Descendant,
  type DocumentValue,
} from '../types';

export function pluginsSurface(tx: Transaction) {
  const draft = getTxDraft(tx);
  return {
    reconfigure: (
      slot: unknown,
      next: unknown,
      options?: {
        migrate?: (input: { document: DocumentValue }) => DocumentValue;
      }
    ) => {
      assertOpen(draft);
      if (draft.reconfiguration) {
        throw new Error(
          'Cannot reconfigure two plugin compartments in one transaction.'
        );
      }
      if (
        options?.migrate &&
        options.migrate({ document: draft.curValue }) !== draft.curValue
      ) {
        throw new Error(
          'Use value.replace to migrate a document before reconfiguration.'
        );
      }
      draft.reconfiguration = [slot, next];
    },
    has: (handle: string | { readonly key: string }) => {
      const owner = draft.params.editor as
        | import('../editor-types').Editor
        | undefined;
      return isString(handle)
        ? Boolean(owner?.kit.pluginsByKey.has(handle))
        : Boolean(owner?.plugin(handle).installed);
    },
  };
}

export function addNodeCommands(
  merged: Record<string, unknown>,
  nodeType: string | undefined,
  tx: Transaction,
  schema: CompiledSchema
) {
  if (
    !isFunction(merged.insert) &&
    isString(nodeType) &&
    schema.element(nodeType) &&
    !schema.isInline(nodeType)
  ) {
    merged.insert = (
      props?: Record<string, unknown>,
      opts?: {
        readonly at?: Path | Point | Selection;
        readonly root?: string;
        readonly select?: boolean;
        readonly [key: string]: unknown;
      }
    ) => {
      const nodeProps = asObject(props) ?? {};
      const resolveDefaultChildren = (): readonly Descendant[] => {
        if (
          !schema.isVoid(nodeType) &&
          !schema.allowsElementType(nodeType, 'text')
        ) {
          if (schema.allowsElementType(nodeType, 'paragraph')) {
            return [{ children: [{ text: '' }], type: 'paragraph' }];
          }
          const candidate = schema.createDefaultChild?.(nodeType);
          if (
            candidate &&
            isElementNode(candidate) &&
            schema.allowsElementType(nodeType, candidate.type)
          ) {
            return [candidate];
          }
          for (const childType of schema.nodes.keys()) {
            if (
              !schema.isInline(childType) &&
              schema.allowsElementType(nodeType, childType)
            ) {
              return [{ children: [{ text: '' }], type: childType }];
            }
          }
        }
        return [{ text: '' }];
      };
      const newNode: ElementNode = {
        ...nodeProps,
        children: Array.isArray(nodeProps.children)
          ? (nodeProps.children as readonly Descendant[])
          : resolveDefaultChildren(),
        type: nodeType,
      };
      return tx.blocks.insert(newNode, opts);
    };
  }
  if (!isFunction(merged.upsert) && isFunction(merged.insert)) {
    const insertFn = merged.insert as (
      props?: Record<string, unknown>,
      opts?: {
        readonly at?: Path | Point | Selection;
        readonly root?: string;
        readonly select?: boolean;
        readonly [key: string]: unknown;
      }
    ) => unknown;
    merged.upsert = (
      props?: Record<string, unknown>,
      opts?: {
        readonly at?: Path | Point | Selection;
        readonly root?: string;
        readonly select?: boolean;
        readonly [key: string]: unknown;
      }
    ) => {
      const curSel = tx.selection();
      const root =
        opts?.root ??
        (curSel && 'root' in curSel && isString(curSel.root)
          ? curSel.root
          : undefined);
      if (
        !opts?.at &&
        isString(nodeType) &&
        nodeType.length > 0 &&
        curSel?.kind === 'text' &&
        curSel.anchor.path.length > 0 &&
        isObj(props)
      ) {
        const blockPath =
          curSel.anchor.path.length > 1
            ? curSel.anchor.path.slice(0, -1)
            : [curSel.anchor.path[0]];
        const curBlock = tx.nodes.get(blockPath, root)?.[0];
        if (
          curBlock &&
          isElementNode(curBlock) &&
          curBlock.type === nodeType &&
          Object.keys(props).length > 0
        ) {
          const { children: _c, type: _t, ...patch } = props;
          if (Object.keys(patch).length > 0) {
            tx.setNodeProps(blockPath, patch, root);
            return blockPath;
          }
        }
      }
      return insertFn(props, opts);
    };
  }
}
