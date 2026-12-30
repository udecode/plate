'use no memo';

import { hasPlugin, type NodeKey, span } from 'platejs';
import { LockPlugin, isOwnLocked } from 'platejs/lock';
import { type EditorElementProps, EditorElement } from 'platejs/static';

import { BaseLockKit } from './lock-config';
import { BaseClausePlugin } from './playbook-plugin';

export function ClauseElementStatic(props: EditorElementProps) {
  const clauseId =
    typeof props.element.clauseId === 'string'
      ? props.element.clauseId
      : undefined;
  const clauseVersion =
    typeof props.element.clauseVersion === 'string'
      ? props.element.clauseVersion
      : undefined;
  let clauseKey: NodeKey | undefined;
  for (const [key, at] of props.editor.doc.nodes(
    span(0, props.editor.doc.size())
  )) {
    const p = props.editor.doc.path(at)?.path;
    if (
      p &&
      p.length === props.path.length &&
      p.every((n, i) => n === props.path[i])
    ) {
      clauseKey = key;
      break;
    }
  }
  const locked =
    Boolean(clauseKey) &&
    hasPlugin(props.editor, LockPlugin) &&
    isOwnLocked(props.editor, clauseKey);

  return (
    <EditorElement
      {...props}
      data-clause-id={clauseId}
      data-slot="clause"
      className="relative my-3 border-s-2 border-primary/30 ps-4"
    >
      {clauseId && (
        <span
          className="mb-1 inline-flex items-center gap-1.5 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground select-none"
          contentEditable={false}
        >
          {clauseId}
          {clauseVersion && <span>v{clauseVersion}</span>}
          {locked && <span>locked</span>}
        </span>
      )}
      {props.children}
    </EditorElement>
  );
}

export const PlaybookStaticKit = [
  BaseClausePlugin.configure({ component: ClauseElementStatic }),
  ...BaseLockKit,
];
