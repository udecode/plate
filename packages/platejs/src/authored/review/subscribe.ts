import {
  AuthoredPolicyPort,
  type Editor,
  isElementNode,
  type NodeKey,
  selectionRoot,
  childrenGet,
  nodeKey,
} from '../../core';
import { getRawDocumentValue } from '../../core/commit-pipeline';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import type { AuthoredApi } from '../contracts';
import { buildRawIndexTables, resolveRawBlockIndex } from '../pre-view';
import type { AuthoredChangesDelta } from '../types';
import type { AuthoredEditorCache } from './cache';

export function subscribeAuthoredChanges(
  editor: Editor,
  cache: AuthoredEditorCache,
  listener: (delta: AuthoredChangesDelta) => void
): () => void {
  const getPort = () =>
    editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  const { listAllChanges } = cache;
  type ChangeSnap = {
    readonly blockKeys: ReadonlyMap<string, NodeKey | string>;
    readonly blockSigs: ReadonlyMap<string, string>;
    readonly changeGroups: ReadonlyMap<string, string>;
    readonly groupMembers: ReadonlyMap<string, string>;
  };

  const captureSnap = (): ChangeSnap => {
    const items = listAllChanges();
    const changeGroups = new Map<string, string>();
    const membersByGroup = new Map<string, string[]>();
    const viewRoot = editor.state.root ?? 'main';
    const children = childrenGet(editor);
    const rawDoc = getRawDocumentValue(editor);
    const rawChildren =
      viewRoot === 'main'
        ? rawDoc.children
        : rawDoc.roots && Object.hasOwn(rawDoc.roots, viewRoot)
          ? rawDoc.roots[viewRoot]
          : [];
    const viewMode =
      getEditorViewAuthored(editor)?.preview ??
      getPort()?.getViewMode?.() ??
      'raw';
    const isPreview = viewMode !== 'raw';
    const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawChildren);
    const rawToProjIdx = new Map<number, number>();
    for (let pi = 0; pi < children.length; pi += 1) {
      const ri = resolveRawBlockIndex(
        children[pi],
        rawChildren,
        rawIndexByRef,
        rawIdCounts
      );
      if (ri >= 0 && !rawToProjIdx.has(ri)) {
        rawToProjIdx.set(ri, pi);
      }
    }

    const blocksByItem = new Map<string, Set<number>>();
    const firstBlockByGroup = new Map<string, number>();

    for (const item of items) {
      const gId =
        item.groupId && item.groupId.length > 0 ? item.groupId : item.id;
      changeGroups.set(item.id, gId);
      let mList = membersByGroup.get(gId);
      if (!mList) {
        mList = [];
        membersByGroup.set(gId, mList);
      }
      mList.push(item.id);

      const primaryRoot = selectionRoot(item.ranges?.[0]) ?? 'main';
      const touched = new Set<number>();
      const addRaw = (rawIdx: number) => {
        const p =
          rawToProjIdx.get(rawIdx) ??
          (!isPreview && rawIdx >= 0 && rawIdx < children.length ? rawIdx : -1);
        if (p >= 0 && p < children.length) touched.add(p);
      };
      if (
        primaryRoot === viewRoot &&
        Array.isArray(item.path) &&
        item.path.length > 0
      ) {
        addRaw(item.path[0]);
      }
      if (item.ranges) {
        for (const r of item.ranges) {
          if ((selectionRoot(r) ?? 'main') !== viewRoot) continue;
          const lo = Math.min(
            r.anchor.path[0] ?? 0,
            r.focus.path[0] ?? r.anchor.path[0] ?? 0
          );
          const hi = Math.max(
            r.anchor.path[0] ?? 0,
            r.focus.path[0] ?? r.anchor.path[0] ?? 0
          );
          for (let b = lo; b <= hi; b += 1) addRaw(b);
        }
      }
      if (touched.size === 0) continue;
      blocksByItem.set(item.id, touched);
      for (const b of touched) {
        const prevFirst = firstBlockByGroup.get(gId);
        if (prevFirst === undefined || b < prevFirst) {
          firstBlockByGroup.set(gId, b);
        }
      }
    }

    const groupMembers = new Map<string, string>();
    for (const [gId, mList] of membersByGroup) {
      mList.sort();
      groupMembers.set(gId, mList.join(','));
    }

    const blockEntries = new Map<number, string[]>();
    for (const item of items) {
      const touched = blocksByItem.get(item.id);
      if (!touched) continue;
      const gId = changeGroups.get(item.id) ?? item.id;
      const anchorBlock = firstBlockByGroup.get(gId) ?? -1;
      for (const b of touched) {
        let list = blockEntries.get(b);
        if (!list) {
          list = [];
          blockEntries.set(b, list);
        }
        list.push(
          `${item.id}|${gId}|${item.authorId}|${item.kind}|${anchorBlock === b ? 'A' : 'S'}`
        );
      }
    }

    const blockSigs = new Map<string, string>();
    const blockKeys = new Map<string, NodeKey | string>();
    for (let i = 0; i < children.length; i += 1) {
      const block = children[i];
      const rawKey =
        nodeKey(editor, block) ??
        nodeKey(editor, [i]) ??
        (isElementNode(block) && typeof block.id === 'string' && block.id
          ? block.id
          : `block-${i}`);
      const keyStr = String(rawKey);
      blockKeys.set(keyStr, rawKey);
      const entries = blockEntries.get(i);
      if (entries && entries.length > 0) {
        entries.sort();
        blockSigs.set(keyStr, entries.join(';'));
      }
    }

    return { blockKeys, blockSigs, changeGroups, groupMembers };
  };

  let prevSnap = captureSnap();

  return editor.subscribe((commit) => {
    if (!commit.docChanged && !commit.sessionSwapped) return;
    const nextSnap = captureSnap();

    const changedSet = new Set<string>();
    const removedSet = new Set<string>();
    const groupsSet = new Set<string>();
    const blocksList: Array<NodeKey | string> = [];
    const blocksSeen = new Set<string>();

    const addBlock = (keyStr: string) => {
      if (blocksSeen.has(keyStr)) return;
      blocksSeen.add(keyStr);
      const keyVal =
        nextSnap.blockKeys.get(keyStr) ?? prevSnap.blockKeys.get(keyStr);
      if (keyVal !== undefined) blocksList.push(keyVal);
    };

    for (const [cId, prevG] of prevSnap.changeGroups) {
      const nextG = nextSnap.changeGroups.get(cId);
      if (nextG === undefined) {
        removedSet.add(cId);
        changedSet.add(cId);
        groupsSet.add(prevG);
      } else if (nextG !== prevG) {
        changedSet.add(cId);
        groupsSet.add(prevG);
        groupsSet.add(nextG);
      }
    }
    for (const [cId, nextG] of nextSnap.changeGroups) {
      if (!prevSnap.changeGroups.has(cId)) {
        changedSet.add(cId);
        groupsSet.add(nextG);
      }
    }
    for (const [gId, prevM] of prevSnap.groupMembers) {
      const nextM = nextSnap.groupMembers.get(gId);
      if (nextM === undefined) {
        removedSet.add(gId);
        groupsSet.add(gId);
      } else if (nextM !== prevM) {
        groupsSet.add(gId);
      }
    }
    for (const gId of nextSnap.groupMembers.keys()) {
      if (!prevSnap.groupMembers.has(gId)) {
        groupsSet.add(gId);
      }
    }

    if (commit.sessionSwapped) {
      for (const keyStr of nextSnap.blockSigs.keys()) {
        addBlock(keyStr);
      }
    } else {
      for (const [keyStr, sig] of nextSnap.blockSigs) {
        if (prevSnap.blockSigs.get(keyStr) !== sig) {
          addBlock(keyStr);
        }
      }
      for (const keyStr of prevSnap.blockSigs.keys()) {
        if (!nextSnap.blockSigs.has(keyStr) && nextSnap.blockKeys.has(keyStr)) {
          addBlock(keyStr);
        }
      }
    }

    prevSnap = nextSnap;
    if (
      !commit.sessionSwapped &&
      blocksList.length === 0 &&
      changedSet.size === 0 &&
      groupsSet.size === 0 &&
      removedSet.size === 0
    ) {
      return;
    }
    listener({
      blocks: blocksList,
      changed: [...changedSet],
      groups: [...groupsSet],
      removed: [...removedSet],
    });
  });
}
