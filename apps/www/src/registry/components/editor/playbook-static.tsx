import { BaseLockPlugin } from 'platejs/lock';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { BaseLockKit } from './lock-static';
import { BaseClausePlugin } from './playbook-plugin';

export function ClauseElementStatic(
  props: EditorElementProps<typeof BaseClausePlugin>
) {
  const { clauseId, clauseVersion } = props.element;
  const lock = props.editor.plugin(BaseLockPlugin);
  const locked = lock.installed && lock.read.isOwnLocked(props.path);

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-clause-id': clauseId,
        'data-slot': 'clause',
      }}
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
