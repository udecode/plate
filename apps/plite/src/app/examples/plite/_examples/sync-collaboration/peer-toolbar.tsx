'use client';

import { reconfigurePlugins, redo, undo } from 'platejs';
import { syncSetOnline } from 'platejs/sync';
import type { MouseEvent, PointerEvent } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';

import {
  type PeerCommand,
  type SyncEditor,
  appendText,
  deleteBackwardFromFirstBlockEnd,
  deleteFirstFragment,
  insertExclamation,
  insertFragmentText,
  liftFirstWrappedBlock,
  mergeSecondBlock,
  moveFirstBlockAfterSecond,
  moveFirstBlockDown,
  removeSecondBlock,
  replaceDocument,
  runPeerCommand,
  selectHello,
  setFirstBlockRole,
  splitFirstText,
  toggleBold,
  unsetFirstBlockRole,
  unwrapFirstBlock,
  wrapFirstBlock,
} from './peer-commands';
import {
  type ExampleRoom,
  type IncompatibleJoinResult,
  type PeerDefinition,
  attemptIncompatibleJoin,
  createCollaborationSchema,
  schemaSlot,
} from './room';

const handleCommandClick = (
  event: MouseEvent<HTMLButtonElement>,
  command: () => void
) => {
  if (event.detail === 0) command();
};

const handleCommandPointerDown = (
  event: PointerEvent<HTMLButtonElement>,
  command: () => void
) => {
  event.preventDefault();
  command();
};

const CommandButton = ({
  children,
  className,
  disabled,
  onRun,
  testId,
}: {
  children: string;
  className?: string;
  disabled?: boolean;
  onRun: () => void;
  testId: string;
}) => (
  <Button
    className={cn('h-8 rounded-md px-2 text-xs', className)}
    data-test-id={testId}
    disabled={disabled}
    onClick={(event) => {
      handleCommandClick(event, onRun);
    }}
    onMouseDown={(event) => event.preventDefault()}
    onPointerDown={(event) => {
      handleCommandPointerDown(event, onRun);
    }}
    size="sm"
    type="button"
    variant="outline"
  >
    {children}
  </Button>
);

const TRANSFORM_ACTIONS: ReadonlyArray<
  Readonly<{
    command: (peer: PeerDefinition) => PeerCommand;
    label: string;
    suffix: string;
  }>
> = [
  {
    command: (peer) => (tx) => appendText(peer, tx),
    label: 'Append',
    suffix: 'append',
  },
  {
    command: (peer) => (tx) => replaceDocument(peer, tx),
    label: 'Replace',
    suffix: 'replace',
  },
  { command: () => removeSecondBlock, label: 'Remove', suffix: 'remove-node' },
  { command: () => splitFirstText, label: 'Split', suffix: 'split-node' },
  { command: () => mergeSecondBlock, label: 'Merge', suffix: 'merge-node' },
  { command: () => moveFirstBlockDown, label: 'Down', suffix: 'move-down' },
  { command: () => setFirstBlockRole, label: 'Set Role', suffix: 'set-node' },
  {
    command: () => unsetFirstBlockRole,
    label: 'Unset Role',
    suffix: 'unset-node',
  },
  { command: () => wrapFirstBlock, label: 'Wrap', suffix: 'wrap-node' },
  { command: () => unwrapFirstBlock, label: 'Unwrap', suffix: 'unwrap' },
  { command: () => liftFirstWrappedBlock, label: 'Lift', suffix: 'lift' },
  {
    command: (peer) => (tx) => insertFragmentText(peer, tx),
    label: 'Fragment',
    suffix: 'insert-fragment',
  },
  {
    command: () => deleteFirstFragment,
    label: 'Delete',
    suffix: 'delete-slice',
  },
  {
    command: () => deleteBackwardFromFirstBlockEnd,
    label: 'Back',
    suffix: 'delete-backward',
  },
  {
    command: () => insertExclamation,
    label: 'Insert !',
    suffix: 'insert-text',
  },
  { command: () => moveFirstBlockAfterSecond, label: 'Move', suffix: 'move' },
];

export const PeerSchemaControls = ({
  editor,
  room,
}: {
  editor: SyncEditor;
  room: ExampleRoom;
}) => {
  const [incompatibleJoin, setIncompatibleJoin] =
    useState<IncompatibleJoinResult | null>(null);
  const [reconfigureError, setReconfigureError] = useState<string | null>(null);

  return (
    <div className="grid gap-2 border-b border-border px-3 py-2 text-xs">
      <div className="flex flex-wrap gap-1.5">
        <CommandButton
          onRun={() => {
            void attemptIncompatibleJoin(room.server).then(setIncompatibleJoin);
          }}
          testId="sync-schema-incompatible-join"
        >
          Join with schema v2
        </CommandButton>
        <CommandButton
          onRun={() => {
            try {
              reconfigurePlugins(
                editor,
                schemaSlot,
                createCollaborationSchema(2)
              );
              setReconfigureError('accepted');
            } catch (error) {
              setReconfigureError(
                error instanceof Error ? error.message : String(error)
              );
            }
          }}
          testId="sync-schema-incompatible-reconfigure"
        >
          Reconfigure to v2
        </CommandButton>
      </div>
      <output data-test-id="sync-schema-incompatible-join-status">
        {incompatibleJoin
          ? `error:${incompatibleJoin.error};local:${incompatibleJoin.localText}`
          : 'not-run'}
      </output>
      <output data-test-id="sync-schema-incompatible-reconfigure-status">
        {reconfigureError ? `error:${reconfigureError}` : 'not-run'}
      </output>
    </div>
  );
};

export const PeerActionBars = ({
  canRedo,
  canUndo,
  editor,
  onRemount,
  peer,
}: {
  canRedo: boolean;
  canUndo: boolean;
  editor: SyncEditor;
  onRemount: () => void;
  peer: PeerDefinition;
}) => (
  <>
    <div className="flex flex-wrap gap-1.5 border-b border-border px-3 py-2">
      <CommandButton
        onRun={() => {
          selectHello(editor);
        }}
        testId={`sync-peer-${peer.id}-select`}
      >
        Select
      </CommandButton>
      <CommandButton
        onRun={() => {
          runPeerCommand(editor, toggleBold);
        }}
        testId={`sync-peer-${peer.id}-mark-bold`}
      >
        Bold
      </CommandButton>
      <CommandButton
        onRun={() => {
          syncSetOnline(editor, false);
        }}
        testId={`sync-peer-${peer.id}-disconnect`}
      >
        Offline
      </CommandButton>
      <CommandButton
        onRun={() => {
          syncSetOnline(editor, true);
        }}
        testId={`sync-peer-${peer.id}-connect`}
      >
        Online
      </CommandButton>
      <CommandButton
        disabled={!canUndo}
        onRun={() => {
          undo(editor);
        }}
        testId={`sync-peer-${peer.id}-undo`}
      >
        Undo
      </CommandButton>
      <CommandButton
        disabled={!canRedo}
        onRun={() => {
          redo(editor);
        }}
        testId={`sync-peer-${peer.id}-redo`}
      >
        Redo
      </CommandButton>
      <CommandButton onRun={onRemount} testId={`sync-peer-${peer.id}-remount`}>
        Remount
      </CommandButton>
    </div>

    <div className="flex flex-wrap gap-1.5 border-b border-border px-3 py-2">
      {TRANSFORM_ACTIONS.map(({ command, label, suffix }) => (
        <CommandButton
          key={suffix}
          onRun={() => {
            runPeerCommand(editor, command(peer));
          }}
          testId={`sync-peer-${peer.id}-${suffix}`}
        >
          {label}
        </CommandButton>
      ))}
    </div>
  </>
);
