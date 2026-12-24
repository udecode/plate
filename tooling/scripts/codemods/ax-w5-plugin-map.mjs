/**
 * Canonical plugin surface -> standalone AX function mapping table used by
 * `ax-w5-reads-verbs-commands.mjs`.
 *
 * Each entry maps `surface` ('api' | 'read' | 'update') -> `methodName` ->
 * `{ fn, subpath, internalPath? }`.
 * Aliases use `{ aliasOf: '<CanonicalPluginName>' }`.
 */

/** @type {Record<string, any>} */
export const PLUGIN_SURFACE_MAP = {
  PromptEditorPlugin: {
    api: {
      getMessage: {
        fn: 'promptEditorMessage',
        internalPath: 'packages/platejs/src/features/prompt-editor/index',
        subpath: 'platejs/prompt-editor',
      },
      isTriggerActive: {
        fn: 'promptEditorIsTriggerActive',
        internalPath: 'packages/platejs/src/features/prompt-editor/index',
        subpath: 'platejs/prompt-editor',
      },
      message: {
        fn: 'promptEditorMessage',
        internalPath: 'packages/platejs/src/features/prompt-editor/index',
        subpath: 'platejs/prompt-editor',
      },
      submit: {
        fn: 'promptEditorSubmit',
        internalPath: 'packages/platejs/src/features/prompt-editor/index',
        subpath: 'platejs/prompt-editor',
      },
      syncValue: {
        fn: 'promptEditorSyncValue',
        internalPath: 'packages/platejs/src/features/prompt-editor/index',
        subpath: 'platejs/prompt-editor',
      },
    },
    read: {
      isTriggerActive: {
        fn: 'promptEditorIsTriggerActive',
        internalPath: 'packages/platejs/src/features/prompt-editor/index',
        subpath: 'platejs/prompt-editor',
      },
      message: {
        fn: 'promptEditorMessage',
        internalPath: 'packages/platejs/src/features/prompt-editor/index',
        subpath: 'platejs/prompt-editor',
      },
    },
    update: {
      setMessage: {
        fn: 'promptEditorSetMessage',
        internalPath: 'packages/platejs/src/features/prompt-editor/index',
        subpath: 'platejs/prompt-editor',
      },
    },
  },
  AuthoredPlugin: {
    api: {
      canRewind: {
        fn: 'authoredCanRewind',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      change: {
        fn: 'authoredChange',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      changes: {
        fn: 'authoredChanges',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      conflicts: {
        fn: 'authoredConflicts',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      details: {
        fn: 'authoredDetails',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      getMode: {
        fn: 'authoredMode',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      getSuggestions: {
        fn: 'authoredSuggestions',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      getViewMode: {
        fn: 'authoredViewMode',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      groupDetails: {
        fn: 'authoredGroupDetails',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      groupMembers: {
        fn: 'authoredGroupMembers',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      groupOf: {
        fn: 'authoredGroupOf',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      groups: {
        fn: 'authoredGroups',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      outcome: {
        fn: 'authoredOutcome',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      project: {
        fn: 'authoredProject',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      reviewOf: {
        fn: 'authoredReviewOf',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      view: {
        fn: 'authoredView',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      viewBlocks: {
        fn: 'authoredViewBlocks',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      acceptAll: {
        fn: 'authoredAcceptAll',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      acceptSuggestion: {
        fn: 'authoredAcceptSuggestion',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      decide: {
        fn: 'authoredDecide',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      propose: {
        fn: 'authoredPropose',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      proposeComparison: {
        fn: 'authoredProposeComparison',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      rejectAll: {
        fn: 'authoredRejectAll',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      rejectSuggestion: {
        fn: 'authoredRejectSuggestion',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      rewind: {
        fn: 'authoredRewind',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      setMode: {
        fn: 'authoredSetMode',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      setView: {
        fn: 'authoredSetView',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      setViewMode: {
        fn: 'authoredSetViewMode',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      subscribeChanges: {
        fn: 'authoredSubscribeChanges',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      subscribeRefusals: {
        fn: 'authoredSubscribeRefusals',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      withdraw: {
        fn: 'authoredWithdraw',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
    },
    read: {
      canRewind: {
        fn: 'authoredCanRewind',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      change: {
        fn: 'authoredChange',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      changes: {
        fn: 'authoredChanges',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      conflicts: {
        fn: 'authoredConflicts',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      details: {
        fn: 'authoredDetails',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      getMode: {
        fn: 'authoredMode',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      getSuggestions: {
        fn: 'authoredSuggestions',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      getViewMode: {
        fn: 'authoredViewMode',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      groupDetails: {
        fn: 'authoredGroupDetails',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      groupMembers: {
        fn: 'authoredGroupMembers',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      groupOf: {
        fn: 'authoredGroupOf',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      groups: {
        fn: 'authoredGroups',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      outcome: {
        fn: 'authoredOutcome',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      project: {
        fn: 'authoredProject',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      reviewOf: {
        fn: 'authoredReviewOf',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      view: {
        fn: 'authoredView',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      viewBlocks: {
        fn: 'authoredViewBlocks',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
    },
    update: {
      acceptAll: {
        fn: 'authoredAcceptAll',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      acceptSuggestion: {
        fn: 'authoredAcceptSuggestion',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      decide: {
        fn: 'authoredDecide',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      propose: {
        fn: 'authoredPropose',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      rejectAll: {
        fn: 'authoredRejectAll',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      rejectSuggestion: {
        fn: 'authoredRejectSuggestion',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      rewind: {
        fn: 'authoredRewind',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
      withdraw: {
        fn: 'authoredWithdraw',
        internalPath: 'packages/platejs/src/authored/api',
        subpath: 'platejs/authored',
      },
    },
  },
  authored: {
    aliasOf: 'AuthoredPlugin',
  },
  AuthoredReactPlugin: {
    aliasOf: 'AuthoredPlugin',
  },
  DOMPlugin: {
    api: {
      blur: {
        fn: 'blurEditor',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      deselect: {
        fn: 'deselectEditor',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      editable: {
        fn: 'getEditableElement',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      findEventRange: {
        fn: 'findEventRange',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      focus: {
        fn: 'focusEditor',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      isComposing: {
        fn: 'isEditorComposing',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      isFocused: {
        fn: 'isEditorFocused',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      redrawBlocks: {
        fn: 'redrawEditorBlocks',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      resolveDOMNode: {
        fn: 'resolveDOMNode',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      resolveDOMPoint: {
        fn: 'resolveDOMPoint',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      resolveDOMRange: {
        fn: 'resolveDOMRange',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      resolveEventRange: {
        fn: 'resolveEventRange',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      resolveNode: {
        fn: 'resolveNode',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      resolvePoint: {
        fn: 'resolvePoint',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      resolveRange: {
        fn: 'resolveRange',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      resolveRangeRect: {
        fn: 'resolveRangeRect',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      resolveWindow: {
        fn: 'resolveWindow',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      reveal: {
        fn: 'revealEditorTarget',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      root: {
        fn: 'getEditorRootElement',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      scroll: {
        fn: 'scrollEditor',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      scrollIntoView: {
        fn: 'scrollEditorIntoView',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      select: {
        fn: 'selectEditorDOM',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      toDOMNode: {
        fn: 'toDOMNode',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      toDOMRange: {
        fn: 'toDOMRange',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      toEditorRange: {
        fn: 'toEditorRange',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      toNode: {
        fn: 'toNode',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      toPath: {
        fn: 'toPath',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      visibleRect: {
        fn: 'visibleRect',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
      isAutoScrolling: {
        fn: 'domIsAutoScrolling',
        internalPath: 'packages/platejs/src/dom/auto-scroll',
        subpath: 'platejs/dom',
      },
      autoScroll: {
        fn: 'domAutoScroll',
        internalPath: 'packages/platejs/src/dom/auto-scroll',
        subpath: 'platejs/dom',
      },
    },
    update: {
      autoScroll: {
        fn: 'autoScrollUpdate',
        internalPath: 'packages/platejs/src/core/api-dom',
        subpath: 'platejs',
      },
    },
  },
  HistoryPlugin: {
    api: {
      canRedo: {
        fn: 'canRedo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      canUndo: {
        fn: 'canUndo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      clear: {
        fn: 'historyClear',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      hasRedo: {
        fn: 'canRedo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      hasUndo: {
        fn: 'canUndo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      pending: {
        fn: 'historyPending',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      record: {
        fn: 'historyRecord',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      redo: {
        fn: 'redo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      register: {
        fn: 'historyRegister',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      revert: {
        fn: 'historyRevert',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      undo: {
        fn: 'undo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
    },
    read: {
      canRedo: {
        fn: 'canRedo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      canUndo: {
        fn: 'canUndo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      hasRedo: {
        fn: 'canRedo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      hasUndo: {
        fn: 'canUndo',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      pending: {
        fn: 'historyPending',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
      snapshot: {
        fn: 'historySnapshot',
        internalPath: 'packages/platejs/src/core/queries/editor',
        subpath: 'platejs',
      },
    },
  },
  CollabHistoryPlugin: {
    aliasOf: 'HistoryPlugin',
  },
  HtmlPlugin: {
    api: {
      parse: {
        fn: 'htmlParse',
        internalPath: 'packages/platejs/src/html/editor-html',
        subpath: 'platejs',
      },
      parseDocument: {
        fn: 'htmlParseDocument',
        internalPath: 'packages/platejs/src/html/editor-html',
        subpath: 'platejs',
      },
      parseSlice: {
        fn: 'htmlParseSlice',
        internalPath: 'packages/platejs/src/html/editor-html',
        subpath: 'platejs',
      },
      serialize: {
        fn: 'htmlSerialize',
        internalPath: 'packages/platejs/src/html/editor-html',
        subpath: 'platejs',
      },
    },
  },
  html: {
    aliasOf: 'HtmlPlugin',
  },
  MarkdownPlugin: {
    api: {
      decodeMdast: {
        fn: 'markdownDecodeMdast',
        internalPath: 'packages/platejs/src/markdown/lib/editor-markdown',
        subpath: 'platejs/markdown',
      },
      deserialize: {
        fn: 'markdownDeserialize',
        internalPath: 'packages/platejs/src/markdown/lib/editor-markdown',
        subpath: 'platejs/markdown',
      },
      encodeMdast: {
        fn: 'markdownEncodeMdast',
        internalPath: 'packages/platejs/src/markdown/lib/editor-markdown',
        subpath: 'platejs/markdown',
      },
      parse: {
        fn: 'markdownParse',
        internalPath: 'packages/platejs/src/markdown/lib/editor-markdown',
        subpath: 'platejs/markdown',
      },
      parseInline: {
        fn: 'markdownParseInline',
        internalPath: 'packages/platejs/src/markdown/lib/editor-markdown',
        subpath: 'platejs/markdown',
      },
      parsePlaceholders: {
        fn: 'markdownParsePlaceholders',
        internalPath: 'packages/platejs/src/markdown/lib/editor-markdown',
        subpath: 'platejs/markdown',
      },
      parseSlice: {
        fn: 'markdownParseSlice',
        internalPath: 'packages/platejs/src/markdown/lib/editor-markdown',
        subpath: 'platejs/markdown',
      },
      serialize: {
        fn: 'markdownSerialize',
        internalPath: 'packages/platejs/src/markdown/lib/editor-markdown',
        subpath: 'platejs/markdown',
      },
      stream: {
        fn: 'markdownStream',
        internalPath: 'packages/platejs/src/markdown/lib/editor-markdown',
        subpath: 'platejs/markdown',
      },
    },
  },
  markdown: {
    aliasOf: 'MarkdownPlugin',
  },
  SyncPlugin: {
    api: {
      decide: {
        fn: 'syncDecide',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      disconnect: {
        fn: 'syncDisconnect',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      getCommittedLog: {
        fn: 'syncGetCommittedLog',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      getKeptItems: {
        fn: 'syncGetKeptItems',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      getPendingOutbound: {
        fn: 'syncGetPendingOutbound',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      getPersistedState: {
        fn: 'syncGetPersistedState',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      kept: {
        fn: 'syncKept',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      recover: {
        fn: 'syncRecover',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      remoteCursors: {
        fn: 'syncRemoteCursors',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      setOnline: {
        fn: 'syncSetOnline',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      setPresenceMeta: {
        fn: 'syncSetPresenceMeta',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      status: {
        fn: 'syncStatus',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      subscribeEvent: {
        fn: 'syncSubscribeEvent',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      subscribeKept: {
        fn: 'syncSubscribeKept',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      subscribeStatus: {
        fn: 'syncSubscribeStatus',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      whenSynced: {
        fn: 'syncWhenSynced',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
    },
  },
  sync: {
    aliasOf: 'SyncPlugin',
  },
  LocalSyncPlugin: {
    api: {
      compact: {
        fn: 'localSyncCompact',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      conflicts: {
        fn: 'localSyncConflicts',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      export: {
        fn: 'localSyncExport',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      flush: {
        fn: 'localSyncFlush',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      frontiers: {
        fn: 'localSyncFrontiers',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      importBatch: {
        fn: 'localSyncImportBatch',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      laggingWriters: {
        fn: 'localSyncLaggingWriters',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      mergeEpochs: {
        fn: 'localSyncMergeEpochs',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      resolveConflicts: {
        fn: 'localSyncResolveConflicts',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      rotateEpoch: {
        fn: 'localSyncRotateEpoch',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      subscribe: {
        fn: 'localSyncSubscribe',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      unreadable: {
        fn: 'localSyncUnreadable',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      versionVector: {
        fn: 'localSyncVersionVector',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
      whenReady: {
        fn: 'localSyncWhenReady',
        internalPath: 'packages/platejs/src/sync/api',
        subpath: 'platejs/sync',
      },
    },
  },
  localSync: {
    aliasOf: 'LocalSyncPlugin',
  },
  TablePlugin: {
    api: {
      borders: {
        fn: 'tableBorders',
        subpath: 'platejs/table',
      },
      canMerge: {
        fn: 'tableCanMerge',
        subpath: 'platejs/table',
      },
      canMoveColumn: {
        fn: 'tableCanMoveColumn',
        subpath: 'platejs/table',
      },
      canMoveRow: {
        fn: 'tableCanMoveRow',
        subpath: 'platejs/table',
      },
      canSortColumn: {
        fn: 'tableCanSortColumn',
        subpath: 'platejs/table',
      },
      canSplit: {
        fn: 'tableCanSplit',
        subpath: 'platejs/table',
      },
      cell: {
        fn: 'tableCell',
        subpath: 'platejs/table',
      },
      columnWidths: {
        fn: 'tableColumnWidths',
        subpath: 'platejs/table',
      },
      createResize: {
        fn: 'tableCreateResize',
        subpath: 'platejs/table',
      },
      getMap: {
        fn: 'tableGetMap',
        subpath: 'platejs/table',
      },
      header: {
        fn: 'tableHeader',
        subpath: 'platejs/table',
      },
      insertTable: {
        fn: 'tableInsertTable',
        subpath: 'platejs/table',
      },
      lockState: {
        fn: 'tableLockState',
        subpath: 'platejs/table',
      },
      pasteCells: {
        fn: 'tablePasteCells',
        subpath: 'platejs/table',
      },
      selection: {
        fn: 'tableSelection',
        subpath: 'platejs/table',
      },
      serialize: {
        fn: 'tableSerialize',
        subpath: 'platejs/table',
      },
    },
    read: {
      borders: {
        fn: 'tableBorders',
        subpath: 'platejs/table',
      },
      canMerge: {
        fn: 'tableCanMerge',
        subpath: 'platejs/table',
      },
      canMoveColumn: {
        fn: 'tableCanMoveColumn',
        subpath: 'platejs/table',
      },
      canMoveRow: {
        fn: 'tableCanMoveRow',
        subpath: 'platejs/table',
      },
      canSortColumn: {
        fn: 'tableCanSortColumn',
        subpath: 'platejs/table',
      },
      canSplit: {
        fn: 'tableCanSplit',
        subpath: 'platejs/table',
      },
      cell: {
        fn: 'tableCell',
        subpath: 'platejs/table',
      },
      columnWidths: {
        fn: 'tableColumnWidths',
        subpath: 'platejs/table',
      },
      getMap: {
        fn: 'tableGetMap',
        subpath: 'platejs/table',
      },
      header: {
        fn: 'tableHeader',
        subpath: 'platejs/table',
      },
      lockState: {
        fn: 'tableLockState',
        subpath: 'platejs/table',
      },
      selection: {
        fn: 'tableSelection',
        subpath: 'platejs/table',
      },
      serialize: {
        fn: 'tableSerialize',
        subpath: 'platejs/table',
      },
    },
    update: {
      clearCells: {
        fn: 'tableClearCells',
        subpath: 'platejs/table',
      },
      deleteColumn: {
        fn: 'tableRemoveColumn',
        subpath: 'platejs/table',
      },
      deleteRow: {
        fn: 'tableRemoveRow',
        subpath: 'platejs/table',
      },
      distributeColumns: {
        fn: 'tableDistributeColumns',
        subpath: 'platejs/table',
      },
      duplicateColumn: {
        fn: 'tableDuplicateColumn',
        subpath: 'platejs/table',
      },
      duplicateRow: {
        fn: 'tableDuplicateRow',
        subpath: 'platejs/table',
      },
      insert: {
        fn: 'tableInsert',
        subpath: 'platejs/table',
      },
      insertColumn: {
        fn: 'tableInsertColumn',
        subpath: 'platejs/table',
      },
      insertRow: {
        fn: 'tableInsertRow',
        subpath: 'platejs/table',
      },
      insertTable: {
        fn: 'tableInsertTable',
        subpath: 'platejs/table',
      },
      merge: {
        fn: 'tableMerge',
        subpath: 'platejs/table',
      },
      mergeCells: {
        fn: 'tableMerge',
        subpath: 'platejs/table',
      },
      moveColumn: {
        fn: 'tableMoveColumn',
        subpath: 'platejs/table',
      },
      moveRow: {
        fn: 'tableMoveRow',
        subpath: 'platejs/table',
      },
      remove: {
        fn: 'tableRemove',
        subpath: 'platejs/table',
      },
      removeColumn: {
        fn: 'tableRemoveColumn',
        subpath: 'platejs/table',
      },
      removeRow: {
        fn: 'tableRemoveRow',
        subpath: 'platejs/table',
      },
      resize: {
        fn: 'tableResize',
        subpath: 'platejs/table',
      },
      select: {
        fn: 'tableSelect',
        subpath: 'platejs/table',
      },
      setBorders: {
        fn: 'tableSetBorders',
        subpath: 'platejs/table',
      },
      setCellBackground: {
        fn: 'tableSetCellBackground',
        subpath: 'platejs/table',
      },
      setCellVerticalAlign: {
        fn: 'tableSetCellVerticalAlign',
        subpath: 'platejs/table',
      },
      setStyle: {
        fn: 'tableSetStyle',
        subpath: 'platejs/table',
      },
      sortColumn: {
        fn: 'tableSortColumn',
        subpath: 'platejs/table',
      },
      split: {
        fn: 'tableSplit',
        subpath: 'platejs/table',
      },
      splitCell: {
        fn: 'tableSplit',
        subpath: 'platejs/table',
      },
      toggleBorders: {
        fn: 'tableToggleBorders',
        subpath: 'platejs/table',
      },
      toggleHeader: {
        fn: 'tableToggleHeader',
        subpath: 'platejs/table',
      },
      upsert: {
        fn: 'tableUpsert',
        subpath: 'platejs/table',
      },
    },
  },
  BaseTablePlugin: {
    aliasOf: 'TablePlugin',
  },
  table: {
    aliasOf: 'TablePlugin',
  },
  BaseListPlugin: {
    read: {
      isActive: {
        fn: 'listIsActive',
        subpath: 'platejs',
      },
      marker: {
        fn: 'listMarker',
        subpath: 'platejs',
      },
      ordinal: {
        fn: 'listOrdinal',
        subpath: 'platejs',
      },
    },
    update: {
      clear: {
        fn: 'listClear',
        subpath: 'platejs',
      },
      continue: {
        fn: 'listContinue',
        subpath: 'platejs',
      },
      insert: {
        fn: 'listInsert',
        subpath: 'platejs',
      },
      restart: {
        fn: 'listRestart',
        subpath: 'platejs',
      },
      set: {
        fn: 'listSet',
        subpath: 'platejs',
      },
      toggle: {
        fn: 'listToggle',
        subpath: 'platejs',
      },
      upsert: {
        fn: 'listUpsert',
        subpath: 'platejs',
      },
    },
  },
  ListPlugin: {
    aliasOf: 'BaseListPlugin',
  },
  list: {
    aliasOf: 'BaseListPlugin',
  },
  BaseDetailsPlugin: {
    api: {
      isOpen: {
        fn: 'detailsIsOpen',
        subpath: 'platejs/details',
      },
      reveal: {
        fn: 'detailsReveal',
        subpath: 'platejs/details',
      },
      setOpen: {
        fn: 'detailsSetOpen',
        subpath: 'platejs/details',
      },
      toggleOpen: {
        fn: 'detailsToggleOpen',
        subpath: 'platejs/details',
      },
    },
    update: {
      insert: {
        fn: 'detailsInsert',
        subpath: 'platejs/details',
      },
      toggle: {
        fn: 'detailsToggle',
        subpath: 'platejs/details',
      },
      unwrap: {
        fn: 'detailsUnwrap',
        subpath: 'platejs/details',
      },
      upsert: {
        fn: 'detailsUpsert',
        subpath: 'platejs/details',
      },
      wrap: {
        fn: 'detailsWrap',
        subpath: 'platejs/details',
      },
    },
  },
  DetailsPlugin: {
    aliasOf: 'BaseDetailsPlugin',
  },
  details: {
    aliasOf: 'BaseDetailsPlugin',
  },
  BaseColumnGroupPlugin: {
    update: {
      insert: {
        fn: 'columnGroupInsert',
        subpath: 'platejs/column',
      },
      insertColumn: {
        fn: 'columnGroupInsertColumn',
        subpath: 'platejs/column',
      },
      insertColumns: {
        fn: 'columnGroupInsert',
        subpath: 'platejs/column',
      },
      removeColumn: {
        fn: 'columnGroupRemoveColumn',
        subpath: 'platejs/column',
      },
      resizeColumns: {
        fn: 'columnGroupResizeColumns',
        subpath: 'platejs/column',
      },
      setColumns: {
        fn: 'columnGroupSetColumns',
        subpath: 'platejs/column',
      },
      toggle: {
        fn: 'columnGroupToggle',
        subpath: 'platejs/column',
      },
      unwrap: {
        fn: 'columnGroupUnwrap',
        subpath: 'platejs/column',
      },
      upsert: {
        fn: 'columnGroupUpsert',
        subpath: 'platejs/column',
      },
    },
  },
  ColumnGroupPlugin: {
    aliasOf: 'BaseColumnGroupPlugin',
  },
  columnGroup: {
    aliasOf: 'BaseColumnGroupPlugin',
  },
  BaseColumnItemPlugin: {
    update: {
      insert: {
        fn: 'columnItemInsert',
        subpath: 'platejs/column',
      },
      selectAll: {
        fn: 'columnItemSelectAll',
        subpath: 'platejs/column',
      },
    },
  },
  ColumnItemPlugin: {
    aliasOf: 'BaseColumnItemPlugin',
  },
  columnItem: {
    aliasOf: 'BaseColumnItemPlugin',
  },
  BaseFootnotePlugin: {
    api: {
      anchor: {
        fn: 'footnoteAnchor',
        subpath: 'platejs/footnote',
      },
      definition: {
        fn: 'footnoteDefinition',
        subpath: 'platejs/footnote',
      },
      definitions: {
        fn: 'footnoteDefinitions',
        subpath: 'platejs/footnote',
      },
      isDuplicateDefinition: {
        fn: 'footnoteIsDuplicateDefinition',
        subpath: 'platejs/footnote',
      },
      label: {
        fn: 'footnoteLabel',
        subpath: 'platejs/footnote',
      },
      nextRef: {
        fn: 'footnoteNextRef',
        subpath: 'platejs/footnote',
      },
      references: {
        fn: 'footnoteReferences',
        subpath: 'platejs/footnote',
      },
      refs: {
        fn: 'footnoteRefs',
        subpath: 'platejs/footnote',
      },
    },
    read: {
      anchor: {
        fn: 'footnoteAnchor',
        subpath: 'platejs/footnote',
      },
      definition: {
        fn: 'footnoteDefinition',
        subpath: 'platejs/footnote',
      },
      definitions: {
        fn: 'footnoteDefinitions',
        subpath: 'platejs/footnote',
      },
      isDuplicateDefinition: {
        fn: 'footnoteIsDuplicateDefinition',
        subpath: 'platejs/footnote',
      },
      label: {
        fn: 'footnoteLabel',
        subpath: 'platejs/footnote',
      },
      nextRef: {
        fn: 'footnoteNextRef',
        subpath: 'platejs/footnote',
      },
      references: {
        fn: 'footnoteReferences',
        subpath: 'platejs/footnote',
      },
      refs: {
        fn: 'footnoteRefs',
        subpath: 'platejs/footnote',
      },
    },
    update: {
      createDefinition: {
        fn: 'footnoteCreateDefinition',
        subpath: 'platejs/footnote',
      },
      insert: {
        fn: 'footnoteInsert',
        subpath: 'platejs/footnote',
      },
      normalizeDuplicateDefinition: {
        fn: 'footnoteNormalizeDuplicateDefinition',
        subpath: 'platejs/footnote',
      },
      renumber: {
        fn: 'footnoteRenumber',
        subpath: 'platejs/footnote',
      },
      selectDefinition: {
        fn: 'footnoteSelectDefinition',
        subpath: 'platejs/footnote',
      },
      selectReference: {
        fn: 'footnoteSelectReference',
        subpath: 'platejs/footnote',
      },
    },
  },
  FootnotePlugin: {
    api: {
      anchor: {
        fn: 'footnoteAnchor',
        subpath: 'platejs/footnote',
      },
      definition: {
        fn: 'footnoteDefinition',
        subpath: 'platejs/footnote',
      },
      definitions: {
        fn: 'footnoteDefinitions',
        subpath: 'platejs/footnote',
      },
      focusDefinition: {
        fn: 'footnoteFocusDefinition',
        subpath: 'platejs/footnote/react',
      },
      focusReference: {
        fn: 'footnoteFocusReference',
        subpath: 'platejs/footnote/react',
      },
      isDuplicateDefinition: {
        fn: 'footnoteIsDuplicateDefinition',
        subpath: 'platejs/footnote',
      },
      label: {
        fn: 'footnoteLabel',
        subpath: 'platejs/footnote',
      },
      nextRef: {
        fn: 'footnoteNextRef',
        subpath: 'platejs/footnote',
      },
      references: {
        fn: 'footnoteReferences',
        subpath: 'platejs/footnote',
      },
      refs: {
        fn: 'footnoteRefs',
        subpath: 'platejs/footnote',
      },
    },
    read: {
      anchor: {
        fn: 'footnoteAnchor',
        subpath: 'platejs/footnote',
      },
      definition: {
        fn: 'footnoteDefinition',
        subpath: 'platejs/footnote',
      },
      definitions: {
        fn: 'footnoteDefinitions',
        subpath: 'platejs/footnote',
      },
      isDuplicateDefinition: {
        fn: 'footnoteIsDuplicateDefinition',
        subpath: 'platejs/footnote',
      },
      label: {
        fn: 'footnoteLabel',
        subpath: 'platejs/footnote',
      },
      nextRef: {
        fn: 'footnoteNextRef',
        subpath: 'platejs/footnote',
      },
      references: {
        fn: 'footnoteReferences',
        subpath: 'platejs/footnote',
      },
      refs: {
        fn: 'footnoteRefs',
        subpath: 'platejs/footnote',
      },
    },
    update: {
      createDefinition: {
        fn: 'footnoteCreateDefinition',
        subpath: 'platejs/footnote',
      },
      insert: {
        fn: 'footnoteInsert',
        subpath: 'platejs/footnote',
      },
      normalizeDuplicateDefinition: {
        fn: 'footnoteNormalizeDuplicateDefinition',
        subpath: 'platejs/footnote',
      },
      renumber: {
        fn: 'footnoteRenumber',
        subpath: 'platejs/footnote',
      },
      selectDefinition: {
        fn: 'footnoteSelectDefinition',
        subpath: 'platejs/footnote',
      },
      selectReference: {
        fn: 'footnoteSelectReference',
        subpath: 'platejs/footnote',
      },
    },
  },
  footnote: {
    aliasOf: 'BaseFootnotePlugin',
  },
  BaseTocPlugin: {
    api: {
      collapseAll: {
        fn: 'tocCollapseAll',
        subpath: 'platejs/toc',
      },
      expandAll: {
        fn: 'tocExpandAll',
        subpath: 'platejs/toc',
      },
      fold: {
        fn: 'tocFold',
        subpath: 'platejs/toc',
      },
      foldController: {
        fn: 'tocFoldController',
        subpath: 'platejs/toc',
      },
      foldRegion: {
        fn: 'tocFoldRegion',
        subpath: 'platejs/toc',
      },
      foldSnapshot: {
        fn: 'tocFoldSnapshot',
        subpath: 'platejs/toc',
      },
      getHeadings: {
        fn: 'tocGetHeadings',
        subpath: 'platejs/toc',
      },
      getHoistedId: {
        fn: 'tocGetHoistedId',
        subpath: 'platejs/toc',
      },
      headings: {
        fn: 'tocHeadings',
        subpath: 'platejs/toc',
      },
      hoist: {
        fn: 'tocHoist',
        subpath: 'platejs/toc',
      },
      hoistController: {
        fn: 'tocHoistController',
        subpath: 'platejs/toc',
      },
      hoistState: {
        fn: 'tocHoistState',
        subpath: 'platejs/toc',
      },
      isFolded: {
        fn: 'tocIsFolded',
        subpath: 'platejs/toc',
      },
      pageOfHeading: {
        fn: 'tocPageOfHeading',
        subpath: 'platejs/toc',
      },
      toggleFold: {
        fn: 'tocToggleFold',
        subpath: 'platejs/toc',
      },
      unfold: {
        fn: 'tocUnfold',
        subpath: 'platejs/toc',
      },
      unfoldAll: {
        fn: 'tocUnfoldAll',
        subpath: 'platejs/toc',
      },
      unhoist: {
        fn: 'tocUnhoist',
        subpath: 'platejs/toc',
      },
      zoomOut: {
        fn: 'tocZoomOut',
        subpath: 'platejs/toc',
      },
    },
    read: {
      foldController: {
        fn: 'tocFoldController',
        subpath: 'platejs/toc',
      },
      foldRegion: {
        fn: 'tocFoldRegion',
        subpath: 'platejs/toc',
      },
      foldSnapshot: {
        fn: 'tocFoldSnapshot',
        subpath: 'platejs/toc',
      },
      getHeadings: {
        fn: 'tocGetHeadings',
        subpath: 'platejs/toc',
      },
      getHoistedId: {
        fn: 'tocGetHoistedId',
        subpath: 'platejs/toc',
      },
      headings: {
        fn: 'tocHeadings',
        subpath: 'platejs/toc',
      },
      hoistController: {
        fn: 'tocHoistController',
        subpath: 'platejs/toc',
      },
      hoistState: {
        fn: 'tocHoistState',
        subpath: 'platejs/toc',
      },
      isFolded: {
        fn: 'tocIsFolded',
        subpath: 'platejs/toc',
      },
      pageOfHeading: {
        fn: 'tocPageOfHeading',
        subpath: 'platejs/toc',
      },
    },
    update: {
      insert: {
        fn: 'tocInsert',
        subpath: 'platejs/toc',
      },
      upsert: {
        fn: 'tocUpsert',
        subpath: 'platejs/toc',
      },
    },
  },
  TocPlugin: {
    aliasOf: 'BaseTocPlugin',
  },
  toc: {
    aliasOf: 'BaseTocPlugin',
  },
  dom: {
    aliasOf: 'DOMPlugin',
  },
  DebugPlugin: {
    api: {
      error: {
        fn: 'debugError',
        internalPath: 'packages/platejs/src/core/debug',
        subpath: 'platejs',
      },
      getScrubber: {
        fn: 'debugGetScrubber',
        internalPath: 'packages/platejs/src/core/debug',
        subpath: 'platejs',
      },
      info: {
        fn: 'debugInfo',
        internalPath: 'packages/platejs/src/core/debug',
        subpath: 'platejs',
      },
      log: {
        fn: 'debugLog',
        internalPath: 'packages/platejs/src/core/debug',
        subpath: 'platejs',
      },
      warn: {
        fn: 'debugWarn',
        internalPath: 'packages/platejs/src/core/debug',
        subpath: 'platejs',
      },
    },
  },
  debug: {
    aliasOf: 'DebugPlugin',
  },
  BaseLockPlugin: {
    api: {
      containsLocked: {
        fn: 'containsLocked',
        subpath: 'platejs/lock',
      },
      isLocked: {
        fn: 'isLocked',
        subpath: 'platejs/lock',
      },
      isOwnLocked: {
        fn: 'isOwnLocked',
        subpath: 'platejs/lock',
      },
      isPathLocked: {
        fn: 'isPathLocked',
        subpath: 'platejs/lock',
      },
      isRangeLocked: {
        fn: 'isRangeLocked',
        subpath: 'platejs/lock',
      },
      subscribeRefusals: {
        fn: 'subscribeLockRefusals',
        subpath: 'platejs/lock',
      },
    },
    read: {
      containsLocked: {
        fn: 'containsLocked',
        subpath: 'platejs/lock',
      },
      isLocked: {
        fn: 'isLocked',
        subpath: 'platejs/lock',
      },
      isOwnLocked: {
        fn: 'isOwnLocked',
        subpath: 'platejs/lock',
      },
      isPathLocked: {
        fn: 'isPathLocked',
        subpath: 'platejs/lock',
      },
      isRangeLocked: {
        fn: 'isRangeLocked',
        subpath: 'platejs/lock',
      },
      subscribeRefusals: {
        fn: 'subscribeLockRefusals',
        subpath: 'platejs/lock',
      },
    },
    update: {
      containsLocked: {
        fn: 'containsLocked',
        subpath: 'platejs/lock',
      },
      isLocked: {
        fn: 'isLocked',
        subpath: 'platejs/lock',
      },
      isOwnLocked: {
        fn: 'isOwnLocked',
        subpath: 'platejs/lock',
      },
      isPathLocked: {
        fn: 'isPathLocked',
        subpath: 'platejs/lock',
      },
      isRangeLocked: {
        fn: 'isRangeLocked',
        subpath: 'platejs/lock',
      },
      lock: {
        fn: 'lockNodes',
        subpath: 'platejs/lock',
      },
      lockPath: {
        fn: 'lockPath',
        subpath: 'platejs/lock',
      },
      lockRoot: {
        fn: 'lockRoot',
        subpath: 'platejs/lock',
      },
      onRefusal: {
        fn: 'subscribeLockRefusals',
        subpath: 'platejs/lock',
      },
      toggle: {
        fn: 'toggleLock',
        subpath: 'platejs/lock',
      },
      unlock: {
        fn: 'unlockNodes',
        subpath: 'platejs/lock',
      },
      unlockPath: {
        fn: 'unlockPath',
        subpath: 'platejs/lock',
      },
      unlockRoot: {
        fn: 'unlockRoot',
        subpath: 'platejs/lock',
      },
    },
  },
  LockPlugin: {
    api: {
      containsLocked: {
        fn: 'containsLocked',
        subpath: 'platejs/lock',
      },
      isLocked: {
        fn: 'isLocked',
        subpath: 'platejs/lock',
      },
      isOwnLocked: {
        fn: 'isOwnLocked',
        subpath: 'platejs/lock',
      },
      isPathLocked: {
        fn: 'isPathLocked',
        subpath: 'platejs/lock',
      },
      isRangeLocked: {
        fn: 'isRangeLocked',
        subpath: 'platejs/lock',
      },
      subscribeRefusals: {
        fn: 'subscribeLockRefusals',
        subpath: 'platejs/lock',
      },
    },
    read: {
      containsLocked: {
        fn: 'containsLocked',
        subpath: 'platejs/lock',
      },
      isLocked: {
        fn: 'isLocked',
        subpath: 'platejs/lock',
      },
      isOwnLocked: {
        fn: 'isOwnLocked',
        subpath: 'platejs/lock',
      },
      isPathLocked: {
        fn: 'isPathLocked',
        subpath: 'platejs/lock',
      },
      isRangeLocked: {
        fn: 'isRangeLocked',
        subpath: 'platejs/lock',
      },
      subscribeRefusals: {
        fn: 'subscribeLockRefusals',
        subpath: 'platejs/lock',
      },
    },
    update: {
      containsLocked: {
        fn: 'containsLocked',
        subpath: 'platejs/lock',
      },
      isLocked: {
        fn: 'isLocked',
        subpath: 'platejs/lock',
      },
      isOwnLocked: {
        fn: 'isOwnLocked',
        subpath: 'platejs/lock',
      },
      isPathLocked: {
        fn: 'isPathLocked',
        subpath: 'platejs/lock',
      },
      isRangeLocked: {
        fn: 'isRangeLocked',
        subpath: 'platejs/lock',
      },
      lock: {
        fn: 'lockNodes',
        subpath: 'platejs/lock',
      },
      lockPath: {
        fn: 'lockPath',
        subpath: 'platejs/lock',
      },
      lockRoot: {
        fn: 'lockRoot',
        subpath: 'platejs/lock',
      },
      onRefusal: {
        fn: 'subscribeLockRefusals',
        subpath: 'platejs/lock',
      },
      toggle: {
        fn: 'toggleLock',
        subpath: 'platejs/lock',
      },
      unlock: {
        fn: 'unlockNodes',
        subpath: 'platejs/lock',
      },
      unlockPath: {
        fn: 'unlockPath',
        subpath: 'platejs/lock',
      },
      unlockRoot: {
        fn: 'unlockRoot',
        subpath: 'platejs/lock',
      },
    },
  },
  BaseCommentsPlugin: {
    api: {
      activeIds: {
        fn: 'commentsActiveIds',
        subpath: 'platejs/comments',
      },
      anchors: {
        fn: 'commentsAnchors',
        subpath: 'platejs/comments',
      },
      applyRemote: {
        fn: 'commentsApplyRemote',
        subpath: 'platejs/comments',
      },
      attachment: {
        fn: 'commentsAttachment',
        subpath: 'platejs/comments',
      },
      begin: {
        fn: 'commentsBegin',
        subpath: 'platejs/comments',
      },
      cancel: {
        fn: 'commentsCancel',
        subpath: 'platejs/comments',
      },
      create: {
        fn: 'commentsCreate',
        subpath: 'platejs/comments',
      },
      createThread: {
        fn: 'commentsCreateThread',
        subpath: 'platejs/comments',
      },
      deleteThread: {
        fn: 'commentsRemoveThread',
        subpath: 'platejs/comments',
      },
      discardOrphan: {
        fn: 'commentsDiscardOrphan',
        subpath: 'platejs/comments',
      },
      edit: {
        fn: 'commentsEdit',
        subpath: 'platejs/comments',
      },
      editComment: {
        fn: 'commentsEdit',
        subpath: 'platejs/comments',
      },
      getSnapshot: {
        fn: 'commentsGetSnapshot',
        subpath: 'platejs/comments',
      },
      getThread: {
        fn: 'commentsGetThread',
        subpath: 'platejs/comments',
      },
      getThreads: {
        fn: 'commentsGetThreads',
        subpath: 'platejs/comments',
      },
      idsAt: {
        fn: 'commentsIdsAt',
        subpath: 'platejs/comments',
      },
      listThreads: {
        fn: 'commentsGetThreads',
        subpath: 'platejs/comments',
      },
      pendingRange: {
        fn: 'commentsPendingRange',
        subpath: 'platejs/comments',
      },
      removeMessage: {
        fn: 'commentsRemoveMessage',
        subpath: 'platejs/comments',
      },
      removeThread: {
        fn: 'commentsRemoveThread',
        subpath: 'platejs/comments',
      },
      reopen: {
        fn: 'commentsReopen',
        subpath: 'platejs/comments',
      },
      reply: {
        fn: 'commentsReply',
        subpath: 'platejs/comments',
      },
      resolve: {
        fn: 'commentsResolve',
        subpath: 'platejs/comments',
      },
      setActive: {
        fn: 'commentsSetActive',
        subpath: 'platejs/comments',
      },
      setData: {
        fn: 'commentsSetData',
        subpath: 'platejs/comments',
      },
      subscribeActive: {
        fn: 'commentsSubscribeActive',
        subpath: 'platejs/comments',
      },
      subscribeAnchors: {
        fn: 'commentsSubscribeAnchors',
        subpath: 'platejs/comments',
      },
      subscribeAttachments: {
        fn: 'commentsSubscribeAttachments',
        subpath: 'platejs/comments',
      },
      subscribeSnapshot: {
        fn: 'commentsSubscribeSnapshot',
        subpath: 'platejs/comments',
      },
      subscribeThread: {
        fn: 'commentsSubscribeThread',
        subpath: 'platejs/comments',
      },
      subscribeThreads: {
        fn: 'commentsSubscribeThreads',
        subpath: 'platejs/comments',
      },
    },
    update: {
      addComment: {
        fn: 'commentsAddComment',
        subpath: 'platejs/comments',
      },
      removeComment: {
        fn: 'commentsRemoveComment',
        subpath: 'platejs/comments',
      },
      resolveComment: {
        fn: 'commentsResolveComment',
        subpath: 'platejs/comments',
      },
    },
    commands: {
      addComment: {
        fn: 'commentsAddComment',
        subpath: 'platejs/comments',
      },
      removeComment: {
        fn: 'commentsRemoveComment',
        subpath: 'platejs/comments',
      },
      resolveComment: {
        fn: 'commentsResolveComment',
        subpath: 'platejs/comments',
      },
    },
  },
  CommentsPlugin: {
    api: {
      activeIds: {
        fn: 'commentsActiveIds',
        subpath: 'platejs/comments',
      },
      anchors: {
        fn: 'commentsAnchors',
        subpath: 'platejs/comments',
      },
      applyRemote: {
        fn: 'commentsApplyRemote',
        subpath: 'platejs/comments',
      },
      attachment: {
        fn: 'commentsAttachment',
        subpath: 'platejs/comments',
      },
      begin: {
        fn: 'commentsBegin',
        subpath: 'platejs/comments',
      },
      cancel: {
        fn: 'commentsCancel',
        subpath: 'platejs/comments',
      },
      create: {
        fn: 'commentsCreate',
        subpath: 'platejs/comments',
      },
      createThread: {
        fn: 'commentsCreateThread',
        subpath: 'platejs/comments',
      },
      deleteThread: {
        fn: 'commentsRemoveThread',
        subpath: 'platejs/comments',
      },
      discardOrphan: {
        fn: 'commentsDiscardOrphan',
        subpath: 'platejs/comments',
      },
      edit: {
        fn: 'commentsEdit',
        subpath: 'platejs/comments',
      },
      editComment: {
        fn: 'commentsEdit',
        subpath: 'platejs/comments',
      },
      getSnapshot: {
        fn: 'commentsGetSnapshot',
        subpath: 'platejs/comments',
      },
      getThread: {
        fn: 'commentsGetThread',
        subpath: 'platejs/comments',
      },
      getThreads: {
        fn: 'commentsGetThreads',
        subpath: 'platejs/comments',
      },
      idsAt: {
        fn: 'commentsIdsAt',
        subpath: 'platejs/comments',
      },
      listThreads: {
        fn: 'commentsGetThreads',
        subpath: 'platejs/comments',
      },
      pendingRange: {
        fn: 'commentsPendingRange',
        subpath: 'platejs/comments',
      },
      removeMessage: {
        fn: 'commentsRemoveMessage',
        subpath: 'platejs/comments',
      },
      removeThread: {
        fn: 'commentsRemoveThread',
        subpath: 'platejs/comments',
      },
      reopen: {
        fn: 'commentsReopen',
        subpath: 'platejs/comments',
      },
      reply: {
        fn: 'commentsReply',
        subpath: 'platejs/comments',
      },
      resolve: {
        fn: 'commentsResolve',
        subpath: 'platejs/comments',
      },
      setActive: {
        fn: 'commentsSetActive',
        subpath: 'platejs/comments',
      },
      setData: {
        fn: 'commentsSetData',
        subpath: 'platejs/comments',
      },
      subscribeActive: {
        fn: 'commentsSubscribeActive',
        subpath: 'platejs/comments',
      },
      subscribeAnchors: {
        fn: 'commentsSubscribeAnchors',
        subpath: 'platejs/comments',
      },
      subscribeAttachments: {
        fn: 'commentsSubscribeAttachments',
        subpath: 'platejs/comments',
      },
      subscribeSnapshot: {
        fn: 'commentsSubscribeSnapshot',
        subpath: 'platejs/comments',
      },
      subscribeThread: {
        fn: 'commentsSubscribeThread',
        subpath: 'platejs/comments',
      },
      subscribeThreads: {
        fn: 'commentsSubscribeThreads',
        subpath: 'platejs/comments',
      },
    },
    update: {
      addComment: {
        fn: 'commentsAddComment',
        subpath: 'platejs/comments',
      },
      removeComment: {
        fn: 'commentsRemoveComment',
        subpath: 'platejs/comments',
      },
      resolveComment: {
        fn: 'commentsResolveComment',
        subpath: 'platejs/comments',
      },
    },
    commands: {
      addComment: {
        fn: 'commentsAddComment',
        subpath: 'platejs/comments',
      },
      removeComment: {
        fn: 'commentsRemoveComment',
        subpath: 'platejs/comments',
      },
      resolveComment: {
        fn: 'commentsResolveComment',
        subpath: 'platejs/comments',
      },
    },
  },
  BaseBoardPlugin: {
    api: {
      arrowEnds: {
        fn: 'boardArrowEnds',
        subpath: 'platejs/board',
      },
      listCards: {
        fn: 'boardListCards',
        subpath: 'platejs/board',
      },
      shape: {
        fn: 'boardShape',
        subpath: 'platejs/board',
      },
      shapes: {
        fn: 'boardShapes',
        subpath: 'platejs/board',
      },
      slice: {
        fn: 'boardSlice',
        subpath: 'platejs/board',
      },
      strokePath: {
        fn: 'boardStrokePath',
        subpath: 'platejs/board',
      },
    },
    read: {
      arrowEnds: {
        fn: 'boardArrowEnds',
        subpath: 'platejs/board',
      },
      listCards: {
        fn: 'boardListCards',
        subpath: 'platejs/board',
      },
      shape: {
        fn: 'boardShape',
        subpath: 'platejs/board',
      },
      shapes: {
        fn: 'boardShapes',
        subpath: 'platejs/board',
      },
      slice: {
        fn: 'boardSlice',
        subpath: 'platejs/board',
      },
      strokePath: {
        fn: 'boardStrokePath',
        subpath: 'platejs/board',
      },
    },
    update: {
      insert: {
        fn: 'boardInsert',
        subpath: 'platejs/board',
      },
      insertCopy: {
        fn: 'boardInsertCopy',
        subpath: 'platejs/board',
      },
      move: {
        fn: 'boardMove',
        subpath: 'platejs/board',
      },
      moveCard: {
        fn: 'boardMoveCard',
        subpath: 'platejs/board',
      },
      remove: {
        fn: 'boardRemove',
        subpath: 'platejs/board',
      },
      removeFrame: {
        fn: 'boardRemoveFrame',
        subpath: 'platejs/board',
      },
      resize: {
        fn: 'boardResize',
        subpath: 'platejs/board',
      },
      restack: {
        fn: 'boardRestack',
        subpath: 'platejs/board',
      },
      shape: {
        fn: 'boardShape',
        subpath: 'platejs/board',
      },
      shapes: {
        fn: 'boardShapes',
        subpath: 'platejs/board',
      },
      upsertCard: {
        fn: 'boardUpsertCard',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardInsert',
        subpath: 'platejs/board',
      },
      insertCopy: {
        fn: 'boardInsertCopy',
        subpath: 'platejs/board',
      },
      move: {
        fn: 'boardMove',
        subpath: 'platejs/board',
      },
      moveCard: {
        fn: 'boardMoveCard',
        subpath: 'platejs/board',
      },
      remove: {
        fn: 'boardRemove',
        subpath: 'platejs/board',
      },
      removeFrame: {
        fn: 'boardRemoveFrame',
        subpath: 'platejs/board',
      },
      resize: {
        fn: 'boardResize',
        subpath: 'platejs/board',
      },
      restack: {
        fn: 'boardRestack',
        subpath: 'platejs/board',
      },
      shape: {
        fn: 'boardShape',
        subpath: 'platejs/board',
      },
      shapes: {
        fn: 'boardShapes',
        subpath: 'platejs/board',
      },
      upsertCard: {
        fn: 'boardUpsertCard',
        subpath: 'platejs/board',
      },
    },
  },
  BoardPlugin: {
    api: {
      arrowEnds: {
        fn: 'boardArrowEnds',
        subpath: 'platejs/board',
      },
      listCards: {
        fn: 'boardListCards',
        subpath: 'platejs/board',
      },
      shape: {
        fn: 'boardShape',
        subpath: 'platejs/board',
      },
      shapes: {
        fn: 'boardShapes',
        subpath: 'platejs/board',
      },
      slice: {
        fn: 'boardSlice',
        subpath: 'platejs/board',
      },
      strokePath: {
        fn: 'boardStrokePath',
        subpath: 'platejs/board',
      },
    },
    read: {
      arrowEnds: {
        fn: 'boardArrowEnds',
        subpath: 'platejs/board',
      },
      listCards: {
        fn: 'boardListCards',
        subpath: 'platejs/board',
      },
      shape: {
        fn: 'boardShape',
        subpath: 'platejs/board',
      },
      shapes: {
        fn: 'boardShapes',
        subpath: 'platejs/board',
      },
      slice: {
        fn: 'boardSlice',
        subpath: 'platejs/board',
      },
      strokePath: {
        fn: 'boardStrokePath',
        subpath: 'platejs/board',
      },
    },
    update: {
      insert: {
        fn: 'boardInsert',
        subpath: 'platejs/board',
      },
      insertCopy: {
        fn: 'boardInsertCopy',
        subpath: 'platejs/board',
      },
      move: {
        fn: 'boardMove',
        subpath: 'platejs/board',
      },
      moveCard: {
        fn: 'boardMoveCard',
        subpath: 'platejs/board',
      },
      remove: {
        fn: 'boardRemove',
        subpath: 'platejs/board',
      },
      removeFrame: {
        fn: 'boardRemoveFrame',
        subpath: 'platejs/board',
      },
      resize: {
        fn: 'boardResize',
        subpath: 'platejs/board',
      },
      restack: {
        fn: 'boardRestack',
        subpath: 'platejs/board',
      },
      shape: {
        fn: 'boardShape',
        subpath: 'platejs/board',
      },
      shapes: {
        fn: 'boardShapes',
        subpath: 'platejs/board',
      },
      upsertCard: {
        fn: 'boardUpsertCard',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardInsert',
        subpath: 'platejs/board',
      },
      insertCopy: {
        fn: 'boardInsertCopy',
        subpath: 'platejs/board',
      },
      move: {
        fn: 'boardMove',
        subpath: 'platejs/board',
      },
      moveCard: {
        fn: 'boardMoveCard',
        subpath: 'platejs/board',
      },
      remove: {
        fn: 'boardRemove',
        subpath: 'platejs/board',
      },
      removeFrame: {
        fn: 'boardRemoveFrame',
        subpath: 'platejs/board',
      },
      resize: {
        fn: 'boardResize',
        subpath: 'platejs/board',
      },
      restack: {
        fn: 'boardRestack',
        subpath: 'platejs/board',
      },
      shape: {
        fn: 'boardShape',
        subpath: 'platejs/board',
      },
      shapes: {
        fn: 'boardShapes',
        subpath: 'platejs/board',
      },
      upsertCard: {
        fn: 'boardUpsertCard',
        subpath: 'platejs/board',
      },
    },
  },
  BaseBoardStrokePlugin: {
    update: {
      insert: {
        fn: 'boardStrokeInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardStrokeInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BoardStrokePlugin: {
    update: {
      insert: {
        fn: 'boardStrokeInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardStrokeInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BaseBoardArrowPlugin: {
    update: {
      insert: {
        fn: 'boardArrowInsert',
        subpath: 'platejs/board',
      },
      setEnd: {
        fn: 'boardArrowSetEnd',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardArrowInsert',
        subpath: 'platejs/board',
      },
      setEnd: {
        fn: 'boardArrowSetEnd',
        subpath: 'platejs/board',
      },
    },
  },
  BoardArrowPlugin: {
    update: {
      insert: {
        fn: 'boardArrowInsert',
        subpath: 'platejs/board',
      },
      setEnd: {
        fn: 'boardArrowSetEnd',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardArrowInsert',
        subpath: 'platejs/board',
      },
      setEnd: {
        fn: 'boardArrowSetEnd',
        subpath: 'platejs/board',
      },
    },
  },
  BaseBoardFramePlugin: {
    update: {
      insert: {
        fn: 'boardFrameInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardFrameInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BoardFramePlugin: {
    update: {
      insert: {
        fn: 'boardFrameInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardFrameInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BaseBoardImagePlugin: {
    update: {
      insert: {
        fn: 'boardImageInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardImageInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BoardImagePlugin: {
    update: {
      insert: {
        fn: 'boardImageInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardImageInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BaseBoardNotePlugin: {
    update: {
      insert: {
        fn: 'boardNoteInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardNoteInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BoardNotePlugin: {
    update: {
      insert: {
        fn: 'boardNoteInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardNoteInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BaseBoardGeoPlugin: {
    update: {
      insert: {
        fn: 'boardGeoInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardGeoInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BoardGeoPlugin: {
    update: {
      insert: {
        fn: 'boardGeoInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardGeoInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BaseBoardTextPlugin: {
    update: {
      insert: {
        fn: 'boardTextInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardTextInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BoardTextPlugin: {
    update: {
      insert: {
        fn: 'boardTextInsert',
        subpath: 'platejs/board',
      },
    },
    commands: {
      insert: {
        fn: 'boardTextInsert',
        subpath: 'platejs/board',
      },
    },
  },
  BaseFieldPlugin: {
    api: {
      conditionTargets: {
        fn: 'fieldConditionTargets',
        subpath: 'platejs/field',
      },
      evaluateCondition: {
        fn: 'fieldEvaluateCondition',
        subpath: 'platejs/field',
      },
      field: {
        fn: 'fieldRead',
        subpath: 'platejs/field',
      },
      fields: {
        fn: 'fieldList',
        subpath: 'platejs/field',
      },
      isFieldEditable: {
        fn: 'isFieldEditable',
        subpath: 'platejs/field',
      },
      missingRequired: {
        fn: 'fieldMissingRequired',
        subpath: 'platejs/field',
      },
      submission: {
        fn: 'fieldGetSubmission',
        subpath: 'platejs/field',
      },
      values: {
        fn: 'fieldValues',
        subpath: 'platejs/field',
      },
    },
    read: {
      conditionTargets: {
        fn: 'fieldConditionTargets',
        subpath: 'platejs/field',
      },
      evaluateCondition: {
        fn: 'fieldEvaluateCondition',
        subpath: 'platejs/field',
      },
      field: {
        fn: 'fieldRead',
        subpath: 'platejs/field',
      },
      fields: {
        fn: 'fieldList',
        subpath: 'platejs/field',
      },
      isFieldEditable: {
        fn: 'isFieldEditable',
        subpath: 'platejs/field',
      },
      missingRequired: {
        fn: 'fieldMissingRequired',
        subpath: 'platejs/field',
      },
      submission: {
        fn: 'fieldGetSubmission',
        subpath: 'platejs/field',
      },
      values: {
        fn: 'fieldValues',
        subpath: 'platejs/field',
      },
    },
    update: {
      clearValue: {
        fn: 'fieldClearValue',
        subpath: 'platejs/field',
      },
      conditionTargets: {
        fn: 'fieldConditionTargets',
        subpath: 'platejs/field',
      },
      evaluateCondition: {
        fn: 'fieldEvaluateCondition',
        subpath: 'platejs/field',
      },
      field: {
        fn: 'fieldRead',
        subpath: 'platejs/field',
      },
      fields: {
        fn: 'fieldList',
        subpath: 'platejs/field',
      },
      insert: {
        fn: 'fieldInsert',
        subpath: 'platejs/field',
      },
      isFieldEditable: {
        fn: 'isFieldEditable',
        subpath: 'platejs/field',
      },
      missingRequired: {
        fn: 'fieldMissingRequired',
        subpath: 'platejs/field',
      },
      set: {
        fn: 'fieldSet',
        subpath: 'platejs/field',
      },
      setValue: {
        fn: 'fieldSetValue',
        subpath: 'platejs/field',
      },
      submission: {
        fn: 'fieldGetSubmission',
        subpath: 'platejs/field',
      },
      update: {
        fn: 'fieldUpdate',
        subpath: 'platejs/field',
      },
      values: {
        fn: 'fieldValues',
        subpath: 'platejs/field',
      },
    },
  },
  FieldPlugin: {
    api: {
      conditionTargets: {
        fn: 'fieldConditionTargets',
        subpath: 'platejs/field',
      },
      evaluateCondition: {
        fn: 'fieldEvaluateCondition',
        subpath: 'platejs/field',
      },
      field: {
        fn: 'fieldRead',
        subpath: 'platejs/field',
      },
      fields: {
        fn: 'fieldList',
        subpath: 'platejs/field',
      },
      isFieldEditable: {
        fn: 'isFieldEditable',
        subpath: 'platejs/field',
      },
      missingRequired: {
        fn: 'fieldMissingRequired',
        subpath: 'platejs/field',
      },
      submission: {
        fn: 'fieldGetSubmission',
        subpath: 'platejs/field',
      },
      values: {
        fn: 'fieldValues',
        subpath: 'platejs/field',
      },
    },
    read: {
      conditionTargets: {
        fn: 'fieldConditionTargets',
        subpath: 'platejs/field',
      },
      evaluateCondition: {
        fn: 'fieldEvaluateCondition',
        subpath: 'platejs/field',
      },
      field: {
        fn: 'fieldRead',
        subpath: 'platejs/field',
      },
      fields: {
        fn: 'fieldList',
        subpath: 'platejs/field',
      },
      isFieldEditable: {
        fn: 'isFieldEditable',
        subpath: 'platejs/field',
      },
      missingRequired: {
        fn: 'fieldMissingRequired',
        subpath: 'platejs/field',
      },
      submission: {
        fn: 'fieldGetSubmission',
        subpath: 'platejs/field',
      },
      values: {
        fn: 'fieldValues',
        subpath: 'platejs/field',
      },
    },
    update: {
      clearValue: {
        fn: 'fieldClearValue',
        subpath: 'platejs/field',
      },
      conditionTargets: {
        fn: 'fieldConditionTargets',
        subpath: 'platejs/field',
      },
      evaluateCondition: {
        fn: 'fieldEvaluateCondition',
        subpath: 'platejs/field',
      },
      field: {
        fn: 'fieldRead',
        subpath: 'platejs/field',
      },
      fields: {
        fn: 'fieldList',
        subpath: 'platejs/field',
      },
      insert: {
        fn: 'fieldInsert',
        subpath: 'platejs/field',
      },
      isFieldEditable: {
        fn: 'isFieldEditable',
        subpath: 'platejs/field',
      },
      missingRequired: {
        fn: 'fieldMissingRequired',
        subpath: 'platejs/field',
      },
      set: {
        fn: 'fieldSet',
        subpath: 'platejs/field',
      },
      setValue: {
        fn: 'fieldSetValue',
        subpath: 'platejs/field',
      },
      submission: {
        fn: 'fieldGetSubmission',
        subpath: 'platejs/field',
      },
      update: {
        fn: 'fieldUpdate',
        subpath: 'platejs/field',
      },
      values: {
        fn: 'fieldValues',
        subpath: 'platejs/field',
      },
    },
  },
  BaseInkPlugin: {
    api: {
      canRemoveMark: {
        fn: 'inkCanRemoveMark',
        subpath: 'platejs/ink',
      },
      copy: {
        fn: 'inkCopy',
        subpath: 'platejs/ink',
      },
      digitized: {
        fn: 'inkDigitized',
        subpath: 'platejs/ink',
      },
      documentPassagesExport: {
        fn: 'inkDocumentPassagesExport',
        subpath: 'platejs/ink',
      },
      documentSvg: {
        fn: 'inkDocumentSvg',
        subpath: 'platejs/ink',
      },
      listStrokes: {
        fn: 'inkListStrokes',
        subpath: 'platejs/ink',
      },
      liveMarks: {
        fn: 'inkLiveMarks',
        subpath: 'platejs/ink',
      },
      mark: {
        fn: 'inkMark',
        subpath: 'platejs/ink',
      },
      marks: {
        fn: 'inkMarks',
        subpath: 'platejs/ink',
      },
      overlayStaticHtml: {
        fn: 'inkOverlayStaticHtml',
        subpath: 'platejs/ink',
      },
      passages: {
        fn: 'inkPassages',
        subpath: 'platejs/ink',
      },
      place: {
        fn: 'inkPlace',
        subpath: 'platejs/ink',
      },
      renderPassageSvg: {
        fn: 'inkRenderPassageSvg',
        subpath: 'platejs/ink',
      },
      round: {
        fn: 'inkRound',
        subpath: 'platejs/ink',
      },
      rounds: {
        fn: 'inkRounds',
        subpath: 'platejs/ink',
      },
      shownMarks: {
        fn: 'inkShownMarks',
        subpath: 'platejs/ink',
      },
      strokeText: {
        fn: 'inkStrokeText',
        subpath: 'platejs/ink',
      },
      strokeTexts: {
        fn: 'inkStrokeTexts',
        subpath: 'platejs/ink',
      },
      toSvgPath: {
        fn: 'inkToSvgPath',
        subpath: 'platejs/ink',
      },
    },
    read: {
      canRemoveMark: {
        fn: 'inkCanRemoveMark',
        subpath: 'platejs/ink',
      },
      copy: {
        fn: 'inkCopy',
        subpath: 'platejs/ink',
      },
      digitized: {
        fn: 'inkDigitized',
        subpath: 'platejs/ink',
      },
      documentPassagesExport: {
        fn: 'inkDocumentPassagesExport',
        subpath: 'platejs/ink',
      },
      documentSvg: {
        fn: 'inkDocumentSvg',
        subpath: 'platejs/ink',
      },
      listStrokes: {
        fn: 'inkListStrokes',
        subpath: 'platejs/ink',
      },
      liveMarks: {
        fn: 'inkLiveMarks',
        subpath: 'platejs/ink',
      },
      mark: {
        fn: 'inkMark',
        subpath: 'platejs/ink',
      },
      marks: {
        fn: 'inkMarks',
        subpath: 'platejs/ink',
      },
      overlayStaticHtml: {
        fn: 'inkOverlayStaticHtml',
        subpath: 'platejs/ink',
      },
      passages: {
        fn: 'inkPassages',
        subpath: 'platejs/ink',
      },
      place: {
        fn: 'inkPlace',
        subpath: 'platejs/ink',
      },
      renderPassageSvg: {
        fn: 'inkRenderPassageSvg',
        subpath: 'platejs/ink',
      },
      round: {
        fn: 'inkRound',
        subpath: 'platejs/ink',
      },
      rounds: {
        fn: 'inkRounds',
        subpath: 'platejs/ink',
      },
      shownMarks: {
        fn: 'inkShownMarks',
        subpath: 'platejs/ink',
      },
      strokeText: {
        fn: 'inkStrokeText',
        subpath: 'platejs/ink',
      },
      strokeTexts: {
        fn: 'inkStrokeTexts',
        subpath: 'platejs/ink',
      },
      toSvgPath: {
        fn: 'inkToSvgPath',
        subpath: 'platejs/ink',
      },
    },
    update: {
      add: {
        fn: 'inkAdd',
        subpath: 'platejs/ink',
      },
      addStroke: {
        fn: 'inkAddStroke',
        subpath: 'platejs/ink',
      },
      bindStrokeText: {
        fn: 'inkBindStrokeText',
        subpath: 'platejs/ink',
      },
      dropDigitized: {
        fn: 'inkDropDigitized',
        subpath: 'platejs/ink',
      },
      duplicateBlocks: {
        fn: 'inkDuplicateBlocks',
        subpath: 'platejs/ink',
      },
      duplicateMarks: {
        fn: 'inkDuplicateMarks',
        subpath: 'platejs/ink',
      },
      reanchor: {
        fn: 'inkReanchor',
        subpath: 'platejs/ink',
      },
      remove: {
        fn: 'inkRemove',
        subpath: 'platejs/ink',
      },
      removeStroke: {
        fn: 'inkRemoveStroke',
        subpath: 'platejs/ink',
      },
      setDigitized: {
        fn: 'inkSetDigitized',
        subpath: 'platejs/ink',
      },
      setStrokeTextMode: {
        fn: 'inkSetStrokeTextMode',
        subpath: 'platejs/ink',
      },
      submitRound: {
        fn: 'inkSubmitRound',
        subpath: 'platejs/ink',
      },
      unbindStrokeText: {
        fn: 'inkUnbindStrokeText',
        subpath: 'platejs/ink',
      },
      updateMarks: {
        fn: 'inkUpdateMarks',
        subpath: 'platejs/ink',
      },
    },
  },
  InkPlugin: {
    api: {
      addAnchoredMark: {
        fn: 'inkAddAnchoredMark',
        subpath: 'platejs/ink/react',
      },
      canRemoveMark: {
        fn: 'inkCanRemoveMark',
        subpath: 'platejs/ink',
      },
      copy: {
        fn: 'inkCopy',
        subpath: 'platejs/ink',
      },
      digitized: {
        fn: 'inkDigitized',
        subpath: 'platejs/ink',
      },
      documentPassagesExport: {
        fn: 'inkDocumentPassagesExport',
        subpath: 'platejs/ink',
      },
      documentSvg: {
        fn: 'inkDocumentSvg',
        subpath: 'platejs/ink',
      },
      images: {
        fn: 'inkImages',
        subpath: 'platejs/ink/react',
      },
      listStrokes: {
        fn: 'inkListStrokes',
        subpath: 'platejs/ink',
      },
      liveMarks: {
        fn: 'inkLiveMarks',
        subpath: 'platejs/ink',
      },
      mark: {
        fn: 'inkMark',
        subpath: 'platejs/ink',
      },
      marks: {
        fn: 'inkMarks',
        subpath: 'platejs/ink',
      },
      measureAnchor: {
        fn: 'inkMeasureAnchor',
        subpath: 'platejs/ink/react',
      },
      overlayStaticHtml: {
        fn: 'inkOverlayStaticHtml',
        subpath: 'platejs/ink',
      },
      passages: {
        fn: 'inkPassages',
        subpath: 'platejs/ink',
      },
      place: {
        fn: 'inkPlace',
        subpath: 'platejs/ink',
      },
      registerStrokePayload: {
        fn: 'inkRegisterStrokePayload',
        subpath: 'platejs/ink/react',
      },
      renderPassageSvg: {
        fn: 'inkRenderPassageSvg',
        subpath: 'platejs/ink',
      },
      replayMarks: {
        fn: 'inkReplayMarks',
        subpath: 'platejs/ink/react',
      },
      resolveStrokeTipAnchor: {
        fn: 'inkResolveStrokeTipAnchor',
        subpath: 'platejs/ink/react',
      },
      round: {
        fn: 'inkRound',
        subpath: 'platejs/ink',
      },
      rounds: {
        fn: 'inkRounds',
        subpath: 'platejs/ink',
      },
      setDigitizedMode: {
        fn: 'inkSetDigitizedMode',
        subpath: 'platejs/ink/react',
      },
      setFingerDraws: {
        fn: 'inkSetFingerDraws',
        subpath: 'platejs/ink/react',
      },
      setHidden: {
        fn: 'inkSetHidden',
        subpath: 'platejs/ink/react',
      },
      setHiddenAuthors: {
        fn: 'inkSetHiddenAuthors',
        subpath: 'platejs/ink/react',
      },
      setPicked: {
        fn: 'inkSetPicked',
        subpath: 'platejs/ink/react',
      },
      setPrintInk: {
        fn: 'inkSetPrintInk',
        subpath: 'platejs/ink/react',
      },
      setRuler: {
        fn: 'inkSetRuler',
        subpath: 'platejs/ink/react',
      },
      setStrokeBlobStore: {
        fn: 'inkSetStrokeBlobStore',
        subpath: 'platejs/ink/react',
      },
      setStrokePlaybackTime: {
        fn: 'inkSetStrokePlaybackTime',
        subpath: 'platejs/ink/react',
      },
      setStrokePlaybackTimeline: {
        fn: 'inkSetStrokePlaybackTimeline',
        subpath: 'platejs/ink/react',
      },
      setTool: {
        fn: 'inkSetTool',
        subpath: 'platejs/ink/react',
      },
      shownMarks: {
        fn: 'inkShownMarks',
        subpath: 'platejs/ink',
      },
      stopReplay: {
        fn: 'inkStopReplay',
        subpath: 'platejs/ink/react',
      },
      storeStrokePayload: {
        fn: 'inkStoreStrokePayload',
        subpath: 'platejs/ink/react',
      },
      strokeText: {
        fn: 'inkStrokeText',
        subpath: 'platejs/ink',
      },
      strokeTexts: {
        fn: 'inkStrokeTexts',
        subpath: 'platejs/ink',
      },
      toSvgPath: {
        fn: 'inkToSvgPath',
        subpath: 'platejs/ink',
      },
      toggleAuthor: {
        fn: 'inkToggleAuthor',
        subpath: 'platejs/ink/react',
      },
      toggleLastTool: {
        fn: 'inkToggleLastTool',
        subpath: 'platejs/ink/react',
      },
    },
    read: {
      canRemoveMark: {
        fn: 'inkCanRemoveMark',
        subpath: 'platejs/ink',
      },
      copy: {
        fn: 'inkCopy',
        subpath: 'platejs/ink',
      },
      digitized: {
        fn: 'inkDigitized',
        subpath: 'platejs/ink',
      },
      documentPassagesExport: {
        fn: 'inkDocumentPassagesExport',
        subpath: 'platejs/ink',
      },
      documentSvg: {
        fn: 'inkDocumentSvg',
        subpath: 'platejs/ink',
      },
      listStrokes: {
        fn: 'inkListStrokes',
        subpath: 'platejs/ink',
      },
      liveMarks: {
        fn: 'inkLiveMarks',
        subpath: 'platejs/ink',
      },
      mark: {
        fn: 'inkMark',
        subpath: 'platejs/ink',
      },
      marks: {
        fn: 'inkMarks',
        subpath: 'platejs/ink',
      },
      overlayStaticHtml: {
        fn: 'inkOverlayStaticHtml',
        subpath: 'platejs/ink',
      },
      passages: {
        fn: 'inkPassages',
        subpath: 'platejs/ink',
      },
      place: {
        fn: 'inkPlace',
        subpath: 'platejs/ink',
      },
      renderPassageSvg: {
        fn: 'inkRenderPassageSvg',
        subpath: 'platejs/ink',
      },
      round: {
        fn: 'inkRound',
        subpath: 'platejs/ink',
      },
      rounds: {
        fn: 'inkRounds',
        subpath: 'platejs/ink',
      },
      shownMarks: {
        fn: 'inkShownMarks',
        subpath: 'platejs/ink',
      },
      strokeText: {
        fn: 'inkStrokeText',
        subpath: 'platejs/ink',
      },
      strokeTexts: {
        fn: 'inkStrokeTexts',
        subpath: 'platejs/ink',
      },
      toSvgPath: {
        fn: 'inkToSvgPath',
        subpath: 'platejs/ink',
      },
    },
    update: {
      add: {
        fn: 'inkAdd',
        subpath: 'platejs/ink',
      },
      addStroke: {
        fn: 'inkAddStroke',
        subpath: 'platejs/ink',
      },
      bindStrokeText: {
        fn: 'inkBindStrokeText',
        subpath: 'platejs/ink',
      },
      dropDigitized: {
        fn: 'inkDropDigitized',
        subpath: 'platejs/ink',
      },
      duplicateBlocks: {
        fn: 'inkDuplicateBlocks',
        subpath: 'platejs/ink',
      },
      duplicateMarks: {
        fn: 'inkDuplicateMarks',
        subpath: 'platejs/ink',
      },
      reanchor: {
        fn: 'inkReanchor',
        subpath: 'platejs/ink',
      },
      remove: {
        fn: 'inkRemove',
        subpath: 'platejs/ink',
      },
      removeStroke: {
        fn: 'inkRemoveStroke',
        subpath: 'platejs/ink',
      },
      setDigitized: {
        fn: 'inkSetDigitized',
        subpath: 'platejs/ink',
      },
      setStrokeTextMode: {
        fn: 'inkSetStrokeTextMode',
        subpath: 'platejs/ink',
      },
      submitRound: {
        fn: 'inkSubmitRound',
        subpath: 'platejs/ink',
      },
      unbindStrokeText: {
        fn: 'inkUnbindStrokeText',
        subpath: 'platejs/ink',
      },
      updateMarks: {
        fn: 'inkUpdateMarks',
        subpath: 'platejs/ink',
      },
    },
  },
  BaseFindPlugin: {
    api: {
      find: {
        fn: 'findMatches',
        subpath: 'platejs/find',
      },
      getQuery: {
        fn: 'findGetQuery',
        subpath: 'platejs/find',
      },
      matchAt: {
        fn: 'findMatchAt',
        subpath: 'platejs/find',
      },
      matches: {
        fn: 'findGetMatches',
        subpath: 'platejs/find',
      },
      move: {
        fn: 'findMove',
        subpath: 'platejs/find',
      },
      search: {
        fn: 'findSearch',
        subpath: 'platejs/find',
      },
      setActiveIndex: {
        fn: 'findSetActiveIndex',
        subpath: 'platejs/find',
      },
    },
    update: {
      replace: {
        fn: 'findReplace',
        subpath: 'platejs/find',
      },
      replaceAll: {
        fn: 'findReplaceAll',
        subpath: 'platejs/find',
      },
      select: {
        fn: 'findSelect',
        subpath: 'platejs/find',
      },
      setQuery: {
        fn: 'findSetQuery',
        subpath: 'platejs/find',
      },
    },
    commands: {
      replace: {
        fn: 'findReplace',
        subpath: 'platejs/find',
      },
      replaceAll: {
        fn: 'findReplaceAll',
        subpath: 'platejs/find',
      },
      select: {
        fn: 'findSelect',
        subpath: 'platejs/find',
      },
      setQuery: {
        fn: 'findSetQuery',
        subpath: 'platejs/find',
      },
    },
  },
  FindPlugin: {
    api: {
      find: {
        fn: 'findMatches',
        subpath: 'platejs/find',
      },
      getQuery: {
        fn: 'findGetQuery',
        subpath: 'platejs/find',
      },
      matchAt: {
        fn: 'findMatchAt',
        subpath: 'platejs/find',
      },
      matches: {
        fn: 'findGetMatches',
        subpath: 'platejs/find',
      },
      move: {
        fn: 'findMove',
        subpath: 'platejs/find',
      },
      search: {
        fn: 'findSearch',
        subpath: 'platejs/find',
      },
      setActiveIndex: {
        fn: 'findSetActiveIndex',
        subpath: 'platejs/find',
      },
      setQuery: {
        fn: 'findSetQuery',
        subpath: 'platejs/find',
      },
    },
    update: {
      replace: {
        fn: 'findReplace',
        subpath: 'platejs/find',
      },
      replaceAll: {
        fn: 'findReplaceAll',
        subpath: 'platejs/find',
      },
      select: {
        fn: 'findSelect',
        subpath: 'platejs/find',
      },
      setQuery: {
        fn: 'findSetQuery',
        subpath: 'platejs/find',
      },
    },
    commands: {
      replace: {
        fn: 'findReplace',
        subpath: 'platejs/find',
      },
      replaceAll: {
        fn: 'findReplaceAll',
        subpath: 'platejs/find',
      },
      select: {
        fn: 'findSelect',
        subpath: 'platejs/find',
      },
      setQuery: {
        fn: 'findSetQuery',
        subpath: 'platejs/find',
      },
    },
  },
  BaseUploadPlugin: {
    api: {
      accept: {
        fn: 'uploadAccept',
        subpath: 'platejs/upload',
      },
      cancel: {
        fn: 'uploadCancel',
        subpath: 'platejs/upload',
      },
      fitsAfter: {
        fn: 'uploadFitsAfter',
        subpath: 'platejs/upload',
      },
      task: {
        fn: 'uploadTask',
        subpath: 'platejs/upload',
      },
    },
    update: {
      admit: {
        fn: 'uploadAdmit',
        subpath: 'platejs/upload',
      },
      cancel: {
        fn: 'uploadCancel',
        subpath: 'platejs/upload',
      },
      insertDraft: {
        fn: 'uploadInsertDraft',
        subpath: 'platejs/upload',
      },
      retry: {
        fn: 'uploadRetry',
        subpath: 'platejs/upload',
      },
      submit: {
        fn: 'uploadSubmit',
        subpath: 'platejs/upload',
      },
      upsert: {
        fn: 'uploadUpsert',
        subpath: 'platejs/upload',
      },
    },
  },
  UploadPlugin: {
    api: {
      accept: {
        fn: 'uploadAccept',
        subpath: 'platejs/upload',
      },
      cancel: {
        fn: 'uploadCancel',
        subpath: 'platejs/upload',
      },
      fitsAfter: {
        fn: 'uploadFitsAfter',
        subpath: 'platejs/upload',
      },
      task: {
        fn: 'uploadTask',
        subpath: 'platejs/upload',
      },
    },
    update: {
      admit: {
        fn: 'uploadAdmit',
        subpath: 'platejs/upload',
      },
      cancel: {
        fn: 'uploadCancel',
        subpath: 'platejs/upload',
      },
      insertDraft: {
        fn: 'uploadInsertDraft',
        subpath: 'platejs/upload',
      },
      retry: {
        fn: 'uploadRetry',
        subpath: 'platejs/upload',
      },
      submit: {
        fn: 'uploadSubmit',
        subpath: 'platejs/upload',
      },
      upsert: {
        fn: 'uploadUpsert',
        subpath: 'platejs/upload',
      },
    },
  },
  BaseImagePlugin: {
    api: {
      insertUrl: {
        fn: 'imageInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'imageNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'imageInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'imageSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'imageSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  ImagePlugin: {
    api: {
      insertUrl: {
        fn: 'imageInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'imageNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'imageInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'imageSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'imageSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  BaseMediaEmbedPlugin: {
    api: {
      insertUrl: {
        fn: 'mediaEmbedInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'mediaEmbedNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'mediaEmbedInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'mediaEmbedSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'mediaEmbedSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  MediaEmbedPlugin: {
    api: {
      insertUrl: {
        fn: 'mediaEmbedInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'mediaEmbedNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'mediaEmbedInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'mediaEmbedSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'mediaEmbedSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  BaseFilePlugin: {
    api: {
      insertUrl: {
        fn: 'fileInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'fileNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'fileInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'fileSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'fileSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  FilePlugin: {
    api: {
      insertUrl: {
        fn: 'fileInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'fileNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'fileInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'fileSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'fileSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  BaseVideoPlugin: {
    api: {
      insertUrl: {
        fn: 'videoInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'videoNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'videoInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'videoSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'videoSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  VideoPlugin: {
    api: {
      insertUrl: {
        fn: 'videoInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'videoNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'videoInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'videoSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'videoSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  BaseAudioPlugin: {
    api: {
      insertUrl: {
        fn: 'audioInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'audioNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'audioInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'audioSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'audioSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  AudioPlugin: {
    api: {
      insertUrl: {
        fn: 'audioInsertUrl',
        subpath: 'platejs/media',
      },
      normalizeUrl: {
        fn: 'audioNormalizeUrl',
        subpath: 'platejs/media',
      },
    },
    update: {
      insert: {
        fn: 'audioInsert',
        subpath: 'platejs/media',
      },
      set: {
        fn: 'audioSet',
        subpath: 'platejs/media',
      },
      setUrl: {
        fn: 'audioSetUrl',
        subpath: 'platejs/media',
      },
    },
  },
  MediaGuardPlugin: {
    api: {
      validateUrl: {
        fn: 'mediaGuardValidateUrl',
        subpath: 'platejs/media',
      },
    },
  },
  BaseParagraphPlugin: {
    update: {
      remove: {
        fn: 'paragraphRemove',
        subpath: 'platejs',
      },
      toggle: {
        fn: 'paragraphToggle',
        subpath: 'platejs',
      },
      upsert: {
        fn: 'paragraphUpsert',
        subpath: 'platejs',
      },
    },
  },
  ParagraphPlugin: {
    update: {
      remove: {
        fn: 'paragraphRemove',
        subpath: 'platejs/react',
      },
      toggle: {
        fn: 'paragraphToggle',
        subpath: 'platejs/react',
      },
      upsert: {
        fn: 'paragraphUpsert',
        subpath: 'platejs/react',
      },
    },
  },
  BaseHeadingPlugin: {
    read: {
      canSetLevel: {
        fn: 'headingCanSetLevel',
        subpath: 'platejs',
      },
      isActive: {
        fn: 'headingIsActive',
        subpath: 'platejs',
      },
      level: {
        fn: 'headingLevel',
        subpath: 'platejs',
      },
    },
    update: {
      insert: {
        fn: 'headingInsert',
        subpath: 'platejs',
      },
      setLevel: {
        fn: 'headingSetLevel',
        subpath: 'platejs',
      },
      toggle: {
        fn: 'headingToggle',
        subpath: 'platejs',
      },
      upsert: {
        fn: 'headingUpsert',
        subpath: 'platejs',
      },
    },
  },
  HeadingPlugin: {
    read: {
      canSetLevel: {
        fn: 'headingCanSetLevel',
        subpath: 'platejs/react',
      },
      isActive: {
        fn: 'headingIsActive',
        subpath: 'platejs/react',
      },
      level: {
        fn: 'headingLevel',
        subpath: 'platejs/react',
      },
    },
    update: {
      insert: {
        fn: 'headingInsert',
        subpath: 'platejs/react',
      },
      setLevel: {
        fn: 'headingSetLevel',
        subpath: 'platejs/react',
      },
      toggle: {
        fn: 'headingToggle',
        subpath: 'platejs/react',
      },
      upsert: {
        fn: 'headingUpsert',
        subpath: 'platejs/react',
      },
    },
  },
  BaseBlockquotePlugin: {
    update: {
      insert: {
        fn: 'blockquoteInsert',
        subpath: 'platejs',
      },
      toggle: {
        fn: 'blockquoteToggle',
        subpath: 'platejs',
      },
      untab: {
        fn: 'blockquoteUntab',
        subpath: 'platejs',
      },
      upsert: {
        fn: 'blockquoteUpsert',
        subpath: 'platejs',
      },
      wrap: {
        fn: 'blockquoteWrap',
        subpath: 'platejs',
      },
    },
  },
  BlockquotePlugin: {
    update: {
      insert: {
        fn: 'blockquoteInsert',
        subpath: 'platejs/react',
      },
      toggle: {
        fn: 'blockquoteToggle',
        subpath: 'platejs/react',
      },
      untab: {
        fn: 'blockquoteUntab',
        subpath: 'platejs/react',
      },
      upsert: {
        fn: 'blockquoteUpsert',
        subpath: 'platejs/react',
      },
      wrap: {
        fn: 'blockquoteWrap',
        subpath: 'platejs/react',
      },
    },
  },
  BaseCodeBlockPlugin: {
    update: {
      insert: {
        fn: 'codeBlockInsert',
        subpath: 'platejs',
      },
      selectAll: {
        fn: 'codeBlockSelectAll',
        subpath: 'platejs',
      },
      set: {
        fn: 'codeBlockSet',
        subpath: 'platejs',
      },
      tab: {
        fn: 'codeBlockTab',
        subpath: 'platejs',
      },
      toggle: {
        fn: 'codeBlockToggle',
        subpath: 'platejs',
      },
      untab: {
        fn: 'codeBlockUntab',
        subpath: 'platejs',
      },
      upsert: {
        fn: 'codeBlockUpsert',
        subpath: 'platejs',
      },
    },
  },
  CodeBlockPlugin: {
    update: {
      insert: {
        fn: 'codeBlockInsert',
        subpath: 'platejs/react',
      },
      selectAll: {
        fn: 'codeBlockSelectAll',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'codeBlockSet',
        subpath: 'platejs/react',
      },
      tab: {
        fn: 'codeBlockTab',
        subpath: 'platejs/react',
      },
      toggle: {
        fn: 'codeBlockToggle',
        subpath: 'platejs/react',
      },
      untab: {
        fn: 'codeBlockUntab',
        subpath: 'platejs/react',
      },
      upsert: {
        fn: 'codeBlockUpsert',
        subpath: 'platejs/react',
      },
    },
  },
  BaseHorizontalRulePlugin: {
    update: {
      insert: {
        fn: 'horizontalRuleInsert',
        subpath: 'platejs',
      },
      upsert: {
        fn: 'horizontalRuleUpsert',
        subpath: 'platejs',
      },
    },
  },
  HorizontalRulePlugin: {
    update: {
      insert: {
        fn: 'horizontalRuleInsert',
        subpath: 'platejs/react',
      },
      upsert: {
        fn: 'horizontalRuleUpsert',
        subpath: 'platejs/react',
      },
    },
  },
  BaseLinkPlugin: {
    api: {
      getAttributes: {
        fn: 'linkGetAttributes',
        subpath: 'platejs',
      },
      parseDraft: {
        fn: 'linkParseDraft',
        subpath: 'platejs',
      },
    },
    update: {
      unwrap: {
        fn: 'linkUnwrap',
        subpath: 'platejs',
      },
      upsert: {
        fn: 'linkUpsert',
        subpath: 'platejs',
      },
    },
  },
  LinkPlugin: {
    api: {
      getAttributes: {
        fn: 'linkGetAttributes',
        subpath: 'platejs/react',
      },
      parseDraft: {
        fn: 'linkParseDraft',
        subpath: 'platejs/react',
      },
    },
    update: {
      unwrap: {
        fn: 'linkUnwrap',
        subpath: 'platejs/react',
      },
      upsert: {
        fn: 'linkUpsert',
        subpath: 'platejs/react',
      },
    },
  },
  BaseCalloutPlugin: {
    update: {
      insert: {
        fn: 'calloutInsert',
        subpath: 'platejs/callout',
      },
      toggle: {
        fn: 'calloutToggle',
        subpath: 'platejs/callout',
      },
      unwrap: {
        fn: 'calloutUnwrap',
        subpath: 'platejs/callout',
      },
      upsert: {
        fn: 'calloutUpsert',
        subpath: 'platejs/callout',
      },
      wrap: {
        fn: 'calloutWrap',
        subpath: 'platejs/callout',
      },
    },
  },
  BaseDatePlugin: {
    update: {
      insert: {
        fn: 'dateInsert',
        subpath: 'platejs/date',
      },
    },
  },
  DatePlugin: {
    update: {
      insert: {
        fn: 'dateInsert',
        subpath: 'platejs/date',
      },
    },
  },
  BaseEquationPlugin: {
    update: {
      insert: {
        fn: 'equationInsert',
        subpath: 'platejs/math',
      },
      set: {
        fn: 'equationSet',
        subpath: 'platejs/math',
      },
      upsert: {
        fn: 'equationUpsert',
        subpath: 'platejs/math',
      },
    },
  },
  EquationPlugin: {
    update: {
      insert: {
        fn: 'equationInsert',
        subpath: 'platejs/math',
      },
      set: {
        fn: 'equationSet',
        subpath: 'platejs/math',
      },
      upsert: {
        fn: 'equationUpsert',
        subpath: 'platejs/math',
      },
    },
  },
  BaseInlineEquationPlugin: {
    update: {
      insert: {
        fn: 'inlineEquationInsert',
        subpath: 'platejs/math',
      },
      set: {
        fn: 'inlineEquationSet',
        subpath: 'platejs/math',
      },
      upsert: {
        fn: 'inlineEquationUpsert',
        subpath: 'platejs/math',
      },
    },
  },
  InlineEquationPlugin: {
    update: {
      insert: {
        fn: 'inlineEquationInsert',
        subpath: 'platejs/math',
      },
      set: {
        fn: 'inlineEquationSet',
        subpath: 'platejs/math',
      },
      upsert: {
        fn: 'inlineEquationUpsert',
        subpath: 'platejs/math',
      },
    },
  },
  BaseMentionPlugin: {
    update: {
      insert: {
        fn: 'mentionInsert',
        subpath: 'platejs/mention',
      },
    },
  },
  MentionPlugin: {
    update: {
      insert: {
        fn: 'mentionInsert',
        subpath: 'platejs/mention',
      },
    },
  },
  BaseBookmarkPlugin: {
    api: {
      atSelection: {
        fn: 'bookmarkAtSelection',
        subpath: 'platejs',
      },
      canSet: {
        fn: 'bookmarkCanSet',
        subpath: 'platejs',
      },
      current: {
        fn: 'bookmarkCurrent',
        subpath: 'platejs',
      },
      find: {
        fn: 'bookmarkFind',
        subpath: 'platejs',
      },
      jump: {
        fn: 'bookmarkJump',
        subpath: 'platejs',
      },
      list: {
        fn: 'bookmarkList',
        subpath: 'platejs',
      },
      resolve: {
        fn: 'bookmarkResolve',
        subpath: 'platejs',
      },
    },
    read: {
      atSelection: {
        fn: 'bookmarkAtSelection',
        subpath: 'platejs',
      },
      canSet: {
        fn: 'bookmarkCanSet',
        subpath: 'platejs',
      },
      current: {
        fn: 'bookmarkCurrent',
        subpath: 'platejs',
      },
      find: {
        fn: 'bookmarkFind',
        subpath: 'platejs',
      },
      list: {
        fn: 'bookmarkList',
        subpath: 'platejs',
      },
      resolve: {
        fn: 'bookmarkResolve',
        subpath: 'platejs',
      },
    },
    update: {
      jump: {
        fn: 'bookmarkJump',
        subpath: 'platejs',
      },
      remove: {
        fn: 'bookmarkRemove',
        subpath: 'platejs',
      },
      rename: {
        fn: 'bookmarkRename',
        subpath: 'platejs',
      },
      set: {
        fn: 'bookmarkSet',
        subpath: 'platejs',
      },
    },
  },
  BookmarkPlugin: {
    api: {
      atSelection: {
        fn: 'bookmarkAtSelection',
        subpath: 'platejs/react',
      },
      canSet: {
        fn: 'bookmarkCanSet',
        subpath: 'platejs/react',
      },
      current: {
        fn: 'bookmarkCurrent',
        subpath: 'platejs/react',
      },
      find: {
        fn: 'bookmarkFind',
        subpath: 'platejs/react',
      },
      jump: {
        fn: 'bookmarkJump',
        subpath: 'platejs/react',
      },
      list: {
        fn: 'bookmarkList',
        subpath: 'platejs/react',
      },
      resolve: {
        fn: 'bookmarkResolve',
        subpath: 'platejs/react',
      },
    },
    read: {
      atSelection: {
        fn: 'bookmarkAtSelection',
        subpath: 'platejs/react',
      },
      canSet: {
        fn: 'bookmarkCanSet',
        subpath: 'platejs/react',
      },
      current: {
        fn: 'bookmarkCurrent',
        subpath: 'platejs/react',
      },
      find: {
        fn: 'bookmarkFind',
        subpath: 'platejs/react',
      },
      list: {
        fn: 'bookmarkList',
        subpath: 'platejs/react',
      },
      resolve: {
        fn: 'bookmarkResolve',
        subpath: 'platejs/react',
      },
    },
    update: {
      jump: {
        fn: 'bookmarkJump',
        subpath: 'platejs/react',
      },
      remove: {
        fn: 'bookmarkRemove',
        subpath: 'platejs/react',
      },
      rename: {
        fn: 'bookmarkRename',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'bookmarkSet',
        subpath: 'platejs/react',
      },
    },
  },
  BaseBoldPlugin: {
    read: {
      isActive: {
        fn: 'boldIsActive',
        subpath: 'platejs',
      },
    },
    update: {
      toggle: {
        fn: 'boldToggle',
        subpath: 'platejs',
      },
    },
  },
  BoldPlugin: {
    read: {
      isActive: {
        fn: 'boldIsActive',
        subpath: 'platejs/react',
      },
    },
    update: {
      toggle: {
        fn: 'boldToggle',
        subpath: 'platejs/react',
      },
    },
  },
  BaseItalicPlugin: {
    read: {
      isActive: {
        fn: 'italicIsActive',
        subpath: 'platejs',
      },
    },
    update: {
      toggle: {
        fn: 'italicToggle',
        subpath: 'platejs',
      },
    },
  },
  ItalicPlugin: {
    read: {
      isActive: {
        fn: 'italicIsActive',
        subpath: 'platejs/react',
      },
    },
    update: {
      toggle: {
        fn: 'italicToggle',
        subpath: 'platejs/react',
      },
    },
  },
  BaseUnderlinePlugin: {
    read: {
      isActive: {
        fn: 'underlineIsActive',
        subpath: 'platejs',
      },
    },
    update: {
      toggle: {
        fn: 'underlineToggle',
        subpath: 'platejs',
      },
    },
  },
  UnderlinePlugin: {
    read: {
      isActive: {
        fn: 'underlineIsActive',
        subpath: 'platejs/react',
      },
    },
    update: {
      toggle: {
        fn: 'underlineToggle',
        subpath: 'platejs/react',
      },
    },
  },
  BaseCodePlugin: {
    read: {
      isActive: {
        fn: 'codeIsActive',
        subpath: 'platejs',
      },
    },
    update: {
      toggle: {
        fn: 'codeToggle',
        subpath: 'platejs',
      },
    },
  },
  CodePlugin: {
    read: {
      isActive: {
        fn: 'codeIsActive',
        subpath: 'platejs/react',
      },
    },
    update: {
      toggle: {
        fn: 'codeToggle',
        subpath: 'platejs/react',
      },
    },
  },
  BaseStrikethroughPlugin: {
    read: {
      isActive: {
        fn: 'strikethroughIsActive',
        subpath: 'platejs',
      },
    },
    update: {
      toggle: {
        fn: 'strikethroughToggle',
        subpath: 'platejs',
      },
    },
  },
  StrikethroughPlugin: {
    read: {
      isActive: {
        fn: 'strikethroughIsActive',
        subpath: 'platejs/react',
      },
    },
    update: {
      toggle: {
        fn: 'strikethroughToggle',
        subpath: 'platejs/react',
      },
    },
  },
  BaseHighlightPlugin: {
    read: {
      isActive: {
        fn: 'highlightIsActive',
        subpath: 'platejs',
      },
    },
    update: {
      toggle: {
        fn: 'highlightToggle',
        subpath: 'platejs',
      },
    },
  },
  HighlightPlugin: {
    read: {
      isActive: {
        fn: 'highlightIsActive',
        subpath: 'platejs/react',
      },
    },
    update: {
      toggle: {
        fn: 'highlightToggle',
        subpath: 'platejs/react',
      },
    },
  },
  BaseKbdPlugin: {
    read: {
      isActive: {
        fn: 'kbdIsActive',
        subpath: 'platejs',
      },
    },
    update: {
      toggle: {
        fn: 'kbdToggle',
        subpath: 'platejs',
      },
    },
  },
  KbdPlugin: {
    read: {
      isActive: {
        fn: 'kbdIsActive',
        subpath: 'platejs/react',
      },
    },
    update: {
      toggle: {
        fn: 'kbdToggle',
        subpath: 'platejs/react',
      },
    },
  },
  BaseScriptPlugin: {
    read: {
      isActive: {
        fn: 'scriptIsActive',
        subpath: 'platejs',
      },
      value: {
        fn: 'scriptValue',
        subpath: 'platejs',
      },
    },
    update: {
      clear: {
        fn: 'scriptClear',
        subpath: 'platejs',
      },
      set: {
        fn: 'scriptSet',
        subpath: 'platejs',
      },
      toggle: {
        fn: 'scriptToggle',
        subpath: 'platejs',
      },
    },
  },
  ScriptPlugin: {
    read: {
      isActive: {
        fn: 'scriptIsActive',
        subpath: 'platejs/react',
      },
      value: {
        fn: 'scriptValue',
        subpath: 'platejs/react',
      },
    },
    update: {
      clear: {
        fn: 'scriptClear',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'scriptSet',
        subpath: 'platejs/react',
      },
      toggle: {
        fn: 'scriptToggle',
        subpath: 'platejs/react',
      },
    },
  },
  BaseFormattingPlugin: {
    read: {
      capture: {
        fn: 'formattingCapture',
        subpath: 'platejs',
      },
    },
    update: {
      apply: {
        fn: 'formattingApply',
        subpath: 'platejs',
      },
      capitalize: {
        fn: 'formattingCapitalize',
        subpath: 'platejs',
      },
      clear: {
        fn: 'formattingClear',
        subpath: 'platejs',
      },
    },
  },
  FormattingPlugin: {
    read: {
      capture: {
        fn: 'formattingCapture',
        subpath: 'platejs/react',
      },
    },
    update: {
      apply: {
        fn: 'formattingApply',
        subpath: 'platejs/react',
      },
      capitalize: {
        fn: 'formattingCapitalize',
        subpath: 'platejs/react',
      },
      clear: {
        fn: 'formattingClear',
        subpath: 'platejs/react',
      },
    },
  },
  BaseFormatPainterPlugin: {
    api: {
      arm: {
        fn: 'formatPainterArm',
        subpath: 'platejs',
      },
      copy: {
        fn: 'formatPainterCopy',
        subpath: 'platejs',
      },
      disarm: {
        fn: 'formatPainterDisarm',
        subpath: 'platejs',
      },
      paintFromPointer: {
        fn: 'formatPainterPaintFromPointer',
        subpath: 'platejs',
      },
      paste: {
        fn: 'formatPainterPaste',
        subpath: 'platejs',
      },
    },
    read: {
      capture: {
        fn: 'formatPainterCapture',
        subpath: 'platejs',
      },
    },
  },
  FormatPainterPlugin: {
    api: {
      arm: {
        fn: 'formatPainterArm',
        subpath: 'platejs/react',
      },
      copy: {
        fn: 'formatPainterCopy',
        subpath: 'platejs/react',
      },
      disarm: {
        fn: 'formatPainterDisarm',
        subpath: 'platejs/react',
      },
      paintFromPointer: {
        fn: 'formatPainterPaintFromPointer',
        subpath: 'platejs/react',
      },
      paste: {
        fn: 'formatPainterPaste',
        subpath: 'platejs/react',
      },
    },
    read: {
      capture: {
        fn: 'formatPainterCapture',
        subpath: 'platejs/react',
      },
    },
  },
  BaseFontColorPlugin: {
    read: {
      isActive: {
        fn: 'fontColorIsActive',
        subpath: 'platejs',
      },
      value: {
        fn: 'fontColorValue',
        subpath: 'platejs',
      },
    },
    update: {
      clear: {
        fn: 'fontColorClear',
        subpath: 'platejs',
      },
      set: {
        fn: 'fontColorSet',
        subpath: 'platejs',
      },
    },
  },
  FontColorPlugin: {
    read: {
      isActive: {
        fn: 'fontColorIsActive',
        subpath: 'platejs/react',
      },
      value: {
        fn: 'fontColorValue',
        subpath: 'platejs/react',
      },
    },
    update: {
      clear: {
        fn: 'fontColorClear',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'fontColorSet',
        subpath: 'platejs/react',
      },
    },
  },
  BaseFontBackgroundColorPlugin: {
    read: {
      isActive: {
        fn: 'fontBackgroundColorIsActive',
        subpath: 'platejs',
      },
      value: {
        fn: 'fontBackgroundColorValue',
        subpath: 'platejs',
      },
    },
    update: {
      clear: {
        fn: 'fontBackgroundColorClear',
        subpath: 'platejs',
      },
      set: {
        fn: 'fontBackgroundColorSet',
        subpath: 'platejs',
      },
    },
  },
  FontBackgroundColorPlugin: {
    read: {
      isActive: {
        fn: 'fontBackgroundColorIsActive',
        subpath: 'platejs/react',
      },
      value: {
        fn: 'fontBackgroundColorValue',
        subpath: 'platejs/react',
      },
    },
    update: {
      clear: {
        fn: 'fontBackgroundColorClear',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'fontBackgroundColorSet',
        subpath: 'platejs/react',
      },
    },
  },
  BaseFontSizePlugin: {
    read: {
      isActive: {
        fn: 'fontSizeIsActive',
        subpath: 'platejs',
      },
      value: {
        fn: 'fontSizeValue',
        subpath: 'platejs',
      },
    },
    update: {
      clear: {
        fn: 'fontSizeClear',
        subpath: 'platejs',
      },
      set: {
        fn: 'fontSizeSet',
        subpath: 'platejs',
      },
    },
  },
  FontSizePlugin: {
    read: {
      isActive: {
        fn: 'fontSizeIsActive',
        subpath: 'platejs/react',
      },
      value: {
        fn: 'fontSizeValue',
        subpath: 'platejs/react',
      },
    },
    update: {
      clear: {
        fn: 'fontSizeClear',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'fontSizeSet',
        subpath: 'platejs/react',
      },
    },
  },
  BaseFontFamilyPlugin: {
    read: {
      isActive: {
        fn: 'fontFamilyIsActive',
        subpath: 'platejs',
      },
      value: {
        fn: 'fontFamilyValue',
        subpath: 'platejs',
      },
    },
    update: {
      clear: {
        fn: 'fontFamilyClear',
        subpath: 'platejs',
      },
      set: {
        fn: 'fontFamilySet',
        subpath: 'platejs',
      },
    },
  },
  FontFamilyPlugin: {
    read: {
      isActive: {
        fn: 'fontFamilyIsActive',
        subpath: 'platejs/react',
      },
      value: {
        fn: 'fontFamilyValue',
        subpath: 'platejs/react',
      },
    },
    update: {
      clear: {
        fn: 'fontFamilyClear',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'fontFamilySet',
        subpath: 'platejs/react',
      },
    },
  },
  BaseTextAlignPlugin: {
    read: {
      value: {
        fn: 'textAlignValue',
        subpath: 'platejs',
      },
    },
    update: {
      clear: {
        fn: 'textAlignClear',
        subpath: 'platejs',
      },
      set: {
        fn: 'textAlignSet',
        subpath: 'platejs',
      },
    },
  },
  TextAlignPlugin: {
    read: {
      value: {
        fn: 'textAlignValue',
        subpath: 'platejs/react',
      },
    },
    update: {
      clear: {
        fn: 'textAlignClear',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'textAlignSet',
        subpath: 'platejs/react',
      },
    },
  },
  BaseLineHeightPlugin: {
    read: {
      value: {
        fn: 'lineHeightValue',
        subpath: 'platejs',
      },
    },
    update: {
      clear: {
        fn: 'lineHeightClear',
        subpath: 'platejs',
      },
      clearSpacing: {
        fn: 'lineHeightClearSpacing',
        subpath: 'platejs',
      },
      set: {
        fn: 'lineHeightSet',
        subpath: 'platejs',
      },
      setSpacing: {
        fn: 'lineHeightSetSpacing',
        subpath: 'platejs',
      },
    },
  },
  LineHeightPlugin: {
    read: {
      value: {
        fn: 'lineHeightValue',
        subpath: 'platejs/react',
      },
    },
    update: {
      clear: {
        fn: 'lineHeightClear',
        subpath: 'platejs/react',
      },
      clearSpacing: {
        fn: 'lineHeightClearSpacing',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'lineHeightSet',
        subpath: 'platejs/react',
      },
      setSpacing: {
        fn: 'lineHeightSetSpacing',
        subpath: 'platejs/react',
      },
    },
  },
  BaseIndentPlugin: {
    update: {
      clear: {
        fn: 'indentClear',
        subpath: 'platejs',
      },
      decrease: {
        fn: 'indentDecrease',
        subpath: 'platejs',
      },
      increase: {
        fn: 'indentIncrease',
        subpath: 'platejs',
      },
      indent: {
        fn: 'indentIncrease',
        subpath: 'platejs',
      },
      outdent: {
        fn: 'indentDecrease',
        subpath: 'platejs',
      },
      set: {
        fn: 'indentSet',
        subpath: 'platejs',
      },
      setParagraphIndent: {
        fn: 'indentSetParagraphIndent',
        subpath: 'platejs',
      },
      setTabStops: {
        fn: 'indentSetTabStops',
        subpath: 'platejs',
      },
    },
  },
  IndentPlugin: {
    update: {
      clear: {
        fn: 'indentClear',
        subpath: 'platejs/react',
      },
      decrease: {
        fn: 'indentDecrease',
        subpath: 'platejs/react',
      },
      increase: {
        fn: 'indentIncrease',
        subpath: 'platejs/react',
      },
      indent: {
        fn: 'indentIncrease',
        subpath: 'platejs/react',
      },
      outdent: {
        fn: 'indentDecrease',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'indentSet',
        subpath: 'platejs/react',
      },
      setParagraphIndent: {
        fn: 'indentSetParagraphIndent',
        subpath: 'platejs/react',
      },
      setTabStops: {
        fn: 'indentSetTabStops',
        subpath: 'platejs/react',
      },
    },
  },
  BasePageFlowPlugin: {
    read: {
      flow: {
        fn: 'pageFlowRead',
        subpath: 'platejs',
      },
      keepLinesTogether: {
        fn: 'pageFlowKeepLinesTogether',
        subpath: 'platejs',
      },
      keepWithNext: {
        fn: 'pageFlowKeepWithNext',
        subpath: 'platejs',
      },
      pageBreakAfter: {
        fn: 'pageFlowPageBreakAfter',
        subpath: 'platejs',
      },
      pageBreakBefore: {
        fn: 'pageFlowPageBreakBefore',
        subpath: 'platejs',
      },
      widowControl: {
        fn: 'pageFlowWidowControl',
        subpath: 'platejs',
      },
    },
    update: {
      clear: {
        fn: 'pageFlowClear',
        subpath: 'platejs',
      },
      clearPageFlow: {
        fn: 'pageFlowClear',
        subpath: 'platejs',
      },
      setKeepLinesTogether: {
        fn: 'pageFlowSetKeepLinesTogether',
        subpath: 'platejs',
      },
      setKeepWithNext: {
        fn: 'pageFlowSetKeepWithNext',
        subpath: 'platejs',
      },
      setPageBreakAfter: {
        fn: 'pageFlowSetPageBreakAfter',
        subpath: 'platejs',
      },
      setPageBreakBefore: {
        fn: 'pageFlowSetPageBreakBefore',
        subpath: 'platejs',
      },
      setWidowControl: {
        fn: 'pageFlowSetWidowControl',
        subpath: 'platejs',
      },
    },
  },
  PageFlowPlugin: {
    read: {
      flow: {
        fn: 'pageFlowRead',
        subpath: 'platejs/react',
      },
      keepLinesTogether: {
        fn: 'pageFlowKeepLinesTogether',
        subpath: 'platejs/react',
      },
      keepWithNext: {
        fn: 'pageFlowKeepWithNext',
        subpath: 'platejs/react',
      },
      pageBreakAfter: {
        fn: 'pageFlowPageBreakAfter',
        subpath: 'platejs/react',
      },
      pageBreakBefore: {
        fn: 'pageFlowPageBreakBefore',
        subpath: 'platejs/react',
      },
      widowControl: {
        fn: 'pageFlowWidowControl',
        subpath: 'platejs/react',
      },
    },
    update: {
      clear: {
        fn: 'pageFlowClear',
        subpath: 'platejs/react',
      },
      clearPageFlow: {
        fn: 'pageFlowClear',
        subpath: 'platejs/react',
      },
      setKeepLinesTogether: {
        fn: 'pageFlowSetKeepLinesTogether',
        subpath: 'platejs/react',
      },
      setKeepWithNext: {
        fn: 'pageFlowSetKeepWithNext',
        subpath: 'platejs/react',
      },
      setPageBreakAfter: {
        fn: 'pageFlowSetPageBreakAfter',
        subpath: 'platejs/react',
      },
      setPageBreakBefore: {
        fn: 'pageFlowSetPageBreakBefore',
        subpath: 'platejs/react',
      },
      setWidowControl: {
        fn: 'pageFlowSetWidowControl',
        subpath: 'platejs/react',
      },
    },
  },
  BaseParagraphBorderPlugin: {
    update: {
      clear: {
        fn: 'paragraphBorderClear',
        subpath: 'platejs',
      },
      set: {
        fn: 'paragraphBorderSet',
        subpath: 'platejs',
      },
    },
  },
  ParagraphBorderPlugin: {
    update: {
      clear: {
        fn: 'paragraphBorderClear',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'paragraphBorderSet',
        subpath: 'platejs/react',
      },
    },
  },
  BaseParagraphShadingPlugin: {
    update: {
      clear: {
        fn: 'paragraphShadingClear',
        subpath: 'platejs',
      },
      set: {
        fn: 'paragraphShadingSet',
        subpath: 'platejs',
      },
    },
  },
  ParagraphShadingPlugin: {
    update: {
      clear: {
        fn: 'paragraphShadingClear',
        subpath: 'platejs/react',
      },
      set: {
        fn: 'paragraphShadingSet',
        subpath: 'platejs/react',
      },
    },
  },
  BaseDndPlugin: {
    api: {
      actions: {
        fn: 'dndBlockActions',
        subpath: 'platejs/dnd',
      },
      blockActions: {
        fn: 'dndBlockActions',
        subpath: 'platejs/dnd',
      },
      blockSelection: {
        fn: 'dndBlockSelection',
        subpath: 'platejs/dnd',
      },
      hasTableCellSelection: {
        fn: 'dndHasTableCellSelection',
        subpath: 'platejs/dnd',
      },
      insertBlockBelow: {
        fn: 'dndInsertBlockBelow',
        subpath: 'platejs/dnd',
      },
      isDraggable: {
        fn: 'dndIsDraggable',
        subpath: 'platejs/dnd',
      },
      menuBlocks: {
        fn: 'dndMenuBlocks',
        subpath: 'platejs/dnd',
      },
      selectBlocks: {
        fn: 'dndSelectBlocks',
        subpath: 'platejs/dnd',
      },
    },
    read: {
      blockActions: {
        fn: 'dndBlockActions',
        subpath: 'platejs/dnd',
      },
      blockSelection: {
        fn: 'dndBlockSelection',
        subpath: 'platejs/dnd',
      },
      hasTableCellSelection: {
        fn: 'dndHasTableCellSelection',
        subpath: 'platejs/dnd',
      },
      isDraggable: {
        fn: 'dndIsDraggable',
        subpath: 'platejs/dnd',
      },
      menuBlocks: {
        fn: 'dndMenuBlocks',
        subpath: 'platejs/dnd',
      },
    },
    update: {
      cancelDrag: {
        fn: 'dndCancelDrag',
        subpath: 'platejs/dnd',
      },
      dropBlock: {
        fn: 'dndDropBlock',
        subpath: 'platejs/dnd',
      },
      startDrag: {
        fn: 'dndStartDrag',
        subpath: 'platejs/dnd',
      },
    },
  },
  DndPlugin: {
    api: {
      actions: {
        fn: 'dndBlockActions',
        subpath: 'platejs/dnd/react',
      },
      blockActions: {
        fn: 'dndBlockActions',
        subpath: 'platejs/dnd/react',
      },
      blockSelection: {
        fn: 'dndBlockSelection',
        subpath: 'platejs/dnd/react',
      },
      hasTableCellSelection: {
        fn: 'dndHasTableCellSelection',
        subpath: 'platejs/dnd/react',
      },
      insertBlockBelow: {
        fn: 'dndInsertBlockBelow',
        subpath: 'platejs/dnd/react',
      },
      isDraggable: {
        fn: 'dndIsDraggable',
        subpath: 'platejs/dnd/react',
      },
      menuBlocks: {
        fn: 'dndMenuBlocks',
        subpath: 'platejs/dnd/react',
      },
      selectBlocks: {
        fn: 'dndSelectBlocks',
        subpath: 'platejs/dnd/react',
      },
    },
    read: {
      blockActions: {
        fn: 'dndBlockActions',
        subpath: 'platejs/dnd/react',
      },
      blockSelection: {
        fn: 'dndBlockSelection',
        subpath: 'platejs/dnd/react',
      },
      hasTableCellSelection: {
        fn: 'dndHasTableCellSelection',
        subpath: 'platejs/dnd/react',
      },
      isDraggable: {
        fn: 'dndIsDraggable',
        subpath: 'platejs/dnd/react',
      },
      menuBlocks: {
        fn: 'dndMenuBlocks',
        subpath: 'platejs/dnd/react',
      },
    },
    update: {
      cancelDrag: {
        fn: 'dndCancelDrag',
        subpath: 'platejs/dnd/react',
      },
      dropBlock: {
        fn: 'dndDropBlock',
        subpath: 'platejs/dnd/react',
      },
      startDrag: {
        fn: 'dndStartDrag',
        subpath: 'platejs/dnd/react',
      },
    },
  },
  BaseLintPlugin: {
    api: {
      at: {
        fn: 'lintAt',
        subpath: 'platejs/lint',
      },
      clear: {
        fn: 'lintClear',
        subpath: 'platejs/lint',
      },
      dismiss: {
        fn: 'lintDismiss',
        subpath: 'platejs/lint',
      },
      findings: {
        fn: 'lintFindings',
        subpath: 'platejs/lint',
      },
      range: {
        fn: 'lintRange',
        subpath: 'platejs/lint',
      },
      run: {
        fn: 'lintRun',
        subpath: 'platejs/lint',
      },
    },
    update: {
      fix: {
        fn: 'lintFix',
        subpath: 'platejs/lint',
      },
      move: {
        fn: 'lintMove',
        subpath: 'platejs/lint',
      },
      select: {
        fn: 'lintSelect',
        subpath: 'platejs/lint',
      },
    },
  },
  BaseNonPrintingPlugin: {
    api: {
      isEnabled: {
        fn: 'nonPrintingIsEnabled',
        subpath: 'platejs',
      },
      setEnabled: {
        fn: 'nonPrintingSetEnabled',
        subpath: 'platejs',
      },
      toggle: {
        fn: 'nonPrintingToggle',
        subpath: 'platejs',
      },
    },
    update: {
      setEnabled: {
        fn: 'nonPrintingSetEnabled',
        subpath: 'platejs',
      },
      toggle: {
        fn: 'nonPrintingToggle',
        subpath: 'platejs',
      },
    },
  },
  NonPrintingPlugin: {
    api: {
      isEnabled: {
        fn: 'nonPrintingIsEnabled',
        subpath: 'platejs/non-printing/react',
      },
      setEnabled: {
        fn: 'nonPrintingSetEnabled',
        subpath: 'platejs/non-printing/react',
      },
      toggle: {
        fn: 'nonPrintingToggle',
        subpath: 'platejs/non-printing/react',
      },
    },
    update: {
      setEnabled: {
        fn: 'nonPrintingSetEnabled',
        subpath: 'platejs/non-printing/react',
      },
      toggle: {
        fn: 'nonPrintingToggle',
        subpath: 'platejs/non-printing/react',
      },
    },
  },
  BasePaginationPlugin: {
    api: {
      getPage: {
        fn: 'paginationGetPage',
        subpath: 'platejs/pagination',
      },
      setPage: {
        fn: 'paginationSetPage',
        subpath: 'platejs/pagination',
      },
    },
  },
  PaginationPlugin: {
    api: {
      getEnabled: {
        fn: 'paginationGetEnabled',
        subpath: 'platejs/pagination/react',
      },
      getPage: {
        fn: 'paginationGetPage',
        subpath: 'platejs/pagination',
      },
      getPageGap: {
        fn: 'paginationGetPageGap',
        subpath: 'platejs/pagination/react',
      },
      isEnabled: {
        fn: 'paginationIsEnabled',
        subpath: 'platejs/pagination/react',
      },
      setEnabled: {
        fn: 'paginationSetEnabled',
        subpath: 'platejs/pagination/react',
      },
      setPage: {
        fn: 'paginationSetPage',
        subpath: 'platejs/pagination',
      },
      setPageGap: {
        fn: 'paginationSetPageGap',
        subpath: 'platejs/pagination/react',
      },
      toggle: {
        fn: 'paginationToggle',
        subpath: 'platejs/pagination/react',
      },
    },
  },
  'AIPlugin:headless': {
    api: {
      accept: {
        fn: 'aiAccept',
        subpath: 'platejs/ai',
      },
      apply: {
        fn: 'aiApply',
        subpath: 'platejs/ai',
      },
      discard: {
        fn: 'aiDiscard',
        subpath: 'platejs/ai',
      },
      exportContextMarkdown: {
        fn: 'aiExportContextMarkdown',
        subpath: 'platejs/ai',
      },
      findCommentRange: {
        fn: 'aiFindCommentRange',
        subpath: 'platejs/ai',
      },
      finish: {
        fn: 'aiFinish',
        subpath: 'platejs/ai',
      },
      getPendingProposal: {
        fn: 'aiGetPendingProposal',
        subpath: 'platejs/ai',
      },
      isStreaming: {
        fn: 'aiIsStreaming',
        subpath: 'platejs/ai',
      },
      pushTableCell: {
        fn: 'aiPushTableCell',
        subpath: 'platejs/ai',
      },
      reject: {
        fn: 'aiReject',
        subpath: 'platejs/ai',
      },
      set: {
        fn: 'aiSet',
        subpath: 'platejs/ai',
      },
      setError: {
        fn: 'aiSetError',
        subpath: 'platejs/ai',
      },
      start: {
        fn: 'aiStart',
        subpath: 'platejs/ai',
      },
      suggest: {
        fn: 'aiSuggest',
        subpath: 'platejs/ai',
      },
    },
    update: {
      acceptProposal: {
        fn: 'aiAcceptProposal',
        subpath: 'platejs/ai',
      },
      proposeMarkdown: {
        fn: 'aiProposeMarkdown',
        subpath: 'platejs/ai',
      },
      rejectProposal: {
        fn: 'aiRejectProposal',
        subpath: 'platejs/ai',
      },
      setStreaming: {
        fn: 'aiSetStreaming',
        subpath: 'platejs/ai',
      },
    },
  },
  AIPlugin: {
    api: {
      accept: {
        fn: 'aiAccept',
        subpath: 'platejs/ai/react',
      },
      apply: {
        fn: 'aiApply',
        subpath: 'platejs/ai/react',
      },
      discard: {
        fn: 'aiDiscard',
        subpath: 'platejs/ai/react',
      },
      exportContextMarkdown: {
        fn: 'aiExportContextMarkdown',
        subpath: 'platejs/ai/react',
      },
      findCommentRange: {
        fn: 'aiFindCommentRange',
        subpath: 'platejs/ai/react',
      },
      finish: {
        fn: 'aiFinish',
        subpath: 'platejs/ai/react',
      },
      hide: {
        fn: 'aiHide',
        subpath: 'platejs/ai/react',
      },
      push: {
        fn: 'aiPush',
        subpath: 'platejs/ai/react',
      },
      pushTableCell: {
        fn: 'aiPushTableCell',
        subpath: 'platejs/ai/react',
      },
      reject: {
        fn: 'aiReject',
        subpath: 'platejs/ai/react',
      },
      reset: {
        fn: 'aiReset',
        subpath: 'platejs/ai/react',
      },
      set: {
        fn: 'aiSet',
        subpath: 'platejs/ai/react',
      },
      setError: {
        fn: 'aiSetError',
        subpath: 'platejs/ai/react',
      },
      setShowChanges: {
        fn: 'aiSetShowChanges',
        subpath: 'platejs/ai/react',
      },
      show: {
        fn: 'aiShow',
        subpath: 'platejs/ai/react',
      },
      start: {
        fn: 'aiStart',
        subpath: 'platejs/ai/react',
      },
      stop: {
        fn: 'aiStop',
        subpath: 'platejs/ai/react',
      },
      suggest: {
        fn: 'aiSuggest',
        subpath: 'platejs/ai/react',
      },
      toggleShowChanges: {
        fn: 'aiToggleShowChanges',
        subpath: 'platejs/ai/react',
      },
    },
  },
  BaseCopilotPlugin: {
    api: {
      isSuggested: {
        fn: 'copilotIsSuggested',
        subpath: 'platejs/ai/react',
      },
      stop: {
        fn: 'copilotStop',
        subpath: 'platejs/ai/react',
      },
      triggerSuggestion: {
        fn: 'copilotTriggerSuggestion',
        subpath: 'platejs/ai/react',
      },
    },
    update: {
      accept: {
        fn: 'copilotAccept',
        subpath: 'platejs/ai/react',
      },
      acceptNextWord: {
        fn: 'copilotAcceptNextWord',
        subpath: 'platejs/ai/react',
      },
      reject: {
        fn: 'copilotReject',
        subpath: 'platejs/ai/react',
      },
      setBlockSuggestion: {
        fn: 'copilotSetBlockSuggestion',
        subpath: 'platejs/ai/react',
      },
    },
  },
  CopilotPlugin: {
    api: {
      isSuggested: {
        fn: 'copilotIsSuggested',
        subpath: 'platejs/ai/react',
      },
      stop: {
        fn: 'copilotStop',
        subpath: 'platejs/ai/react',
      },
      triggerSuggestion: {
        fn: 'copilotTriggerSuggestion',
        subpath: 'platejs/ai/react',
      },
    },
    update: {
      accept: {
        fn: 'copilotAccept',
        subpath: 'platejs/ai/react',
      },
      acceptNextWord: {
        fn: 'copilotAcceptNextWord',
        subpath: 'platejs/ai/react',
      },
      reject: {
        fn: 'copilotReject',
        subpath: 'platejs/ai/react',
      },
      setBlockSuggestion: {
        fn: 'copilotSetBlockSuggestion',
        subpath: 'platejs/ai/react',
      },
    },
  },
  NavigationFeedbackPlugin: {
    api: {
      clear: {
        fn: 'navigationFeedbackClear',
        subpath: 'platejs/react',
      },
      flashTarget: {
        fn: 'navigationFeedbackFlashTarget',
        subpath: 'platejs/react',
      },
    },
  },
  ai: {
    aliasOf: 'AIPlugin',
  },
  audio: {
    aliasOf: 'BaseAudioPlugin',
  },
  blockquote: {
    aliasOf: 'BaseBlockquotePlugin',
  },
  board: {
    aliasOf: 'BaseBoardPlugin',
  },
  boardArrow: {
    aliasOf: 'BaseBoardArrowPlugin',
  },
  boardFrame: {
    aliasOf: 'BaseBoardFramePlugin',
  },
  boardGeo: {
    aliasOf: 'BaseBoardGeoPlugin',
  },
  boardImage: {
    aliasOf: 'BaseBoardImagePlugin',
  },
  boardNote: {
    aliasOf: 'BaseBoardNotePlugin',
  },
  boardStroke: {
    aliasOf: 'BaseBoardStrokePlugin',
  },
  boardText: {
    aliasOf: 'BaseBoardTextPlugin',
  },
  bold: {
    aliasOf: 'BaseBoldPlugin',
  },
  bookmark: {
    aliasOf: 'BaseBookmarkPlugin',
  },
  callout: {
    aliasOf: 'BaseCalloutPlugin',
  },
  code: {
    aliasOf: 'BaseCodePlugin',
  },
  codeBlock: {
    aliasOf: 'BaseCodeBlockPlugin',
  },
  code_block: {
    aliasOf: 'BaseCodeBlockPlugin',
  },
  comments: {
    aliasOf: 'BaseCommentsPlugin',
  },
  copilot: {
    aliasOf: 'BaseCopilotPlugin',
  },
  date: {
    aliasOf: 'BaseDatePlugin',
  },
  dnd: {
    aliasOf: 'BaseDndPlugin',
  },
  equation: {
    aliasOf: 'BaseEquationPlugin',
  },
  field: {
    aliasOf: 'BaseFieldPlugin',
  },
  file: {
    aliasOf: 'BaseFilePlugin',
  },
  find: {
    aliasOf: 'BaseFindPlugin',
  },
  fontBackgroundColor: {
    aliasOf: 'BaseFontBackgroundColorPlugin',
  },
  fontColor: {
    aliasOf: 'BaseFontColorPlugin',
  },
  fontFamily: {
    aliasOf: 'BaseFontFamilyPlugin',
  },
  fontSize: {
    aliasOf: 'BaseFontSizePlugin',
  },
  formatPainter: {
    aliasOf: 'BaseFormatPainterPlugin',
  },
  formatting: {
    aliasOf: 'BaseFormattingPlugin',
  },
  heading: {
    aliasOf: 'BaseHeadingPlugin',
  },
  highlight: {
    aliasOf: 'BaseHighlightPlugin',
  },
  horizontalRule: {
    aliasOf: 'BaseHorizontalRulePlugin',
  },
  hr: {
    aliasOf: 'BaseHorizontalRulePlugin',
  },
  image: {
    aliasOf: 'BaseImagePlugin',
  },
  img: {
    aliasOf: 'BaseImagePlugin',
  },
  indent: {
    aliasOf: 'BaseIndentPlugin',
  },
  ink: {
    aliasOf: 'BaseInkPlugin',
  },
  inlineEquation: {
    aliasOf: 'BaseInlineEquationPlugin',
  },
  inline_equation: {
    aliasOf: 'BaseInlineEquationPlugin',
  },
  italic: {
    aliasOf: 'BaseItalicPlugin',
  },
  kbd: {
    aliasOf: 'BaseKbdPlugin',
  },
  lineHeight: {
    aliasOf: 'BaseLineHeightPlugin',
  },
  link: {
    aliasOf: 'BaseLinkPlugin',
  },
  lint: {
    aliasOf: 'BaseLintPlugin',
  },
  lock: {
    aliasOf: 'BaseLockPlugin',
  },
  mediaEmbed: {
    aliasOf: 'BaseMediaEmbedPlugin',
  },
  media_embed: {
    aliasOf: 'BaseMediaEmbedPlugin',
  },
  mention: {
    aliasOf: 'BaseMentionPlugin',
  },
  navigationFeedback: {
    aliasOf: 'NavigationFeedbackPlugin',
  },
  nonPrinting: {
    aliasOf: 'BaseNonPrintingPlugin',
  },
  pageFlow: {
    aliasOf: 'BasePageFlowPlugin',
  },
  pagination: {
    aliasOf: 'BasePaginationPlugin',
  },
  paragraph: {
    aliasOf: 'BaseParagraphPlugin',
  },
  paragraphBorder: {
    aliasOf: 'BaseParagraphBorderPlugin',
  },
  paragraphShading: {
    aliasOf: 'BaseParagraphShadingPlugin',
  },
  script: {
    aliasOf: 'BaseScriptPlugin',
  },
  strikethrough: {
    aliasOf: 'BaseStrikethroughPlugin',
  },
  textAlign: {
    aliasOf: 'BaseTextAlignPlugin',
  },
  underline: {
    aliasOf: 'BaseUnderlinePlugin',
  },
  upload: {
    aliasOf: 'BaseUploadPlugin',
  },
  video: {
    aliasOf: 'BaseVideoPlugin',
  },
  Comments: {
    aliasOf: 'BaseCommentsPlugin',
  },
  Link: {
    aliasOf: 'BaseLinkPlugin',
  },
  NotePlugin: {
    aliasOf: 'BaseBoardNotePlugin',
  },
};

/**
 * Resolve a plugin entry (following `aliasOf`) and return `{ fn, subpath, internalPath? }`
 * for `(pluginNameOrKey, surface, method)`.
 */
export function lookupPluginSurface(pluginNameOrKey, surface, method) {
  let entry = PLUGIN_SURFACE_MAP[pluginNameOrKey];
  let hops = 0;
  while (entry?.aliasOf && hops < 4) {
    entry = PLUGIN_SURFACE_MAP[entry.aliasOf];
    hops += 1;
  }
  if (!entry) return null;
  return entry[surface]?.[method] ?? null;
}

/**
 * Mapping from Plate plugin `subpath` to internal `packages/platejs/src/` entry file
 * so internal `platejs` callers never pull cross-package barrels or cycles.
 */
export const SUBPATH_TO_INTERNAL = Object.freeze({
  'platejs/ai': 'packages/platejs/src/features/ai/index',
  'platejs/ai/react': 'packages/platejs/src/subpaths/ai/react/index',
  'platejs/authored': 'packages/platejs/src/authored/api',
  'platejs/board': 'packages/platejs/src/features/board/index',
  'platejs/callout': 'packages/platejs/src/features/callout/index',
  'platejs/column': 'packages/platejs/src/features/column/index',
  'platejs/comments': 'packages/platejs/src/features/comments/index',
  'platejs/date': 'packages/platejs/src/features/date/index',
  'platejs/details': 'packages/platejs/src/features/details/index',
  'platejs/dnd': 'packages/platejs/src/features/dnd/index',
  'platejs/dnd/react': 'packages/platejs/src/subpaths/dnd/react/index',
  'platejs/doc-audio': 'packages/platejs/src/doc-audio/index',
  'platejs/dom': 'packages/platejs/src/dom/index',
  'platejs/field': 'packages/platejs/src/features/field/index',
  'platejs/find': 'packages/platejs/src/features/find/index',
  'platejs/footnote': 'packages/platejs/src/features/footnote/index',
  'platejs/footnote/react':
    'packages/platejs/src/subpaths/footnote/react/index',
  'platejs/format-painter':
    'packages/platejs/src/features/basic-styles/format-painter',
  'platejs/html': 'packages/platejs/src/html/editor-html',
  'platejs/ink': 'packages/platejs/src/features/ink/index',
  'platejs/ink/react': 'packages/platejs/src/subpaths/ink/react/index',
  'platejs/lint': 'packages/platejs/src/features/lint/index',
  'platejs/lock': 'packages/platejs/src/features/lock/index',
  'platejs/markdown': 'packages/platejs/src/markdown/lib/editor-markdown',
  'platejs/math': 'packages/platejs/src/features/math/index',
  'platejs/media': 'packages/platejs/src/features/media/index',
  'platejs/mention': 'packages/platejs/src/features/mention/index',
  'platejs/navigation/react':
    'packages/platejs/src/subpaths/navigation/react/feedback',
  'platejs/non-printing': 'packages/platejs/src/features/non-printing/index',
  'platejs/non-printing/react':
    'packages/platejs/src/subpaths/non-printing/react/index',
  'platejs/pagination': 'packages/platejs/src/subpaths/pagination/index',
  'platejs/pagination/react':
    'packages/platejs/src/subpaths/pagination/react/index',
  'platejs/prompt-editor': 'packages/platejs/src/features/prompt-editor/index',
  'platejs/sync': 'packages/platejs/src/sync/api',
  'platejs/table': 'packages/platejs/src/features/table/index',
  'platejs/toc': 'packages/platejs/src/features/toc/index',
  'platejs/upload': 'packages/platejs/src/features/upload/index',
});
