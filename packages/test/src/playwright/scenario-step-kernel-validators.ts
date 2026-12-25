import {
  type ValueValidator,
  isBoolean,
  isNullable,
  isOneOf,
  isString,
  isValidatedRecord,
} from './scenario-step-validators';

const isKernelMovement: ValueValidator = (value) =>
  isValidatedRecord(value, {
    axis: isOneOf(
      'document',
      'horizontal',
      'line',
      'unknown',
      'vertical',
      'word'
    ),
    extend: isBoolean,
    key: isString,
    ownership: isOneOf('model-owned', 'native-allowed'),
    reason: isOneOf(
      'model-document-boundary',
      'model-horizontal-inline-void',
      'model-line-browser',
      'model-word-boundary',
      'native-selection-key',
      'native-vertical-layout'
    ),
    reverse: isNullable(isBoolean),
  });

const isKernelSelectionPolicy: ValueValidator = (value) =>
  isValidatedRecord(
    value,
    {
      kind: isOneOf(
        'clear',
        'export-model',
        'import-dom',
        'none',
        'viewport',
        'preserve-model'
      ),
      reason: isOneOf(
        'internal-control',
        'model-owned',
        'native-selection',
        'not-requested',
        'viewport-backed',
        'selection-clear',
        'unknown-selection'
      ),
    },
    true
  );

const isKernelRepairPolicy: ValueValidator = (value) =>
  isValidatedRecord(
    value,
    {
      kind: isOneOf(
        'force-render',
        'none',
        'repair-caret',
        'repair-text',
        'sync-selection'
      ),
      reason: isOneOf(
        'force-render',
        'not-requested',
        'repair-caret',
        'repair-caret-after-text-insert',
        'repair-text',
        'sync-selection'
      ),
    },
    true
  );

const isKernelTransition: ValueValidator = (value) =>
  isValidatedRecord(
    value,
    { allowed: isBoolean, reason: isNullable(isString) },
    true
  );

export const isKernelTraceExpectation: ValueValidator = (value) =>
  isValidatedRecord(
    value,
    {
      commandKind: isNullable(
        isOneOf(
          'format',
          'delete',
          'delete-both',
          'delete-slice',
          'history',
          'insert-break',
          'insert-data',
          'insert-text',
          'move-selection',
          'select',
          'select-all',
          'set-block',
          'transpose-character',
          'toggle-mark'
        )
      ),
      eventFamily: isOneOf(
        'beforeinput',
        'blur',
        'click',
        'compositionend',
        'compositionstart',
        'compositionupdate',
        'copy',
        'cut',
        'dragend',
        'dragover',
        'dragstart',
        'drop',
        'focus',
        'input',
        'keydown',
        'mousedown',
        'paste',
        'repair',
        'selectionchange'
      ),
      movement: isNullable(isKernelMovement),
      ownership: isOneOf(
        'app-owned',
        'deferred',
        'model-owned',
        'native-allowed',
        'native-denied',
        'no-op'
      ),
      repairPolicy: isKernelRepairPolicy,
      selectionChangeOrigin: isOneOf(
        'browser-handle',
        'native-user',
        'programmatic-export',
        'repair-induced',
        'unknown'
      ),
      selectionPolicy: isKernelSelectionPolicy,
      selectionSource: isOneOf(
        'app-owned',
        'composition-owned',
        'dom-current',
        'internal-control',
        'model-owned',
        'viewport-backed',
        'unknown'
      ),
      stateAfter: isOneOf(
        'app-owned',
        'clipboard',
        'composition',
        'dom-selection',
        'dragging',
        'idle',
        'internal-control',
        'model-owned',
        'viewport-backed',
        'repairing'
      ),
      stateBefore: isOneOf(
        'app-owned',
        'clipboard',
        'composition',
        'dom-selection',
        'dragging',
        'idle',
        'internal-control',
        'model-owned',
        'viewport-backed',
        'repairing'
      ),
      targetOwner: isOneOf(
        'app-owned',
        'editor',
        'internal-control',
        'outside-editor',
        'viewport',
        'unknown'
      ),
      transition: isKernelTransition,
    },
    true
  );
