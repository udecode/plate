import { fnv1aHex8 } from '../../internal/engine-kit';
import {
  type SupertagDocumentRecord,
  evaluateDocumentAgainstSchemas,
  planSupertagCellPatch,
  refuse,
} from './document';
import {
  type InlineFormulaContext,
  type InlineFormulaLimits,
  evaluateInlineFormula,
} from './formula';
import { propertyReader, resolveEffectiveDocSchema } from './schema';
import {
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  normalizePropertyKey,
  normalizeSupertagId,
  normalizeSupertagIds,
} from './schema-types';

/** What a button does. Without `targetDocId` it changes the document that holds the button. */
export type WorkspaceButtonAction =
  | Readonly<{ kind: 'addSupertag'; tag: string; targetDocId?: string }>
  | Readonly<{
      kind: 'createDoc';
      properties?: Readonly<Record<string, SupertagScalarValue>>;
      supertags: readonly string[];
      title: string;
    }>
  | Readonly<{ kind: 'removeSupertag'; tag: string; targetDocId?: string }>
  | Readonly<{
      field: string;
      kind: 'setProperty';
      targetDocId?: string;
      value: SupertagScalarValue;
    }>
  | Readonly<{ field: string; kind: 'toggleProperty'; targetDocId?: string }>;

/** A button in a document. `disableIf` is an inline formula. */
export interface WorkspaceButtonDefinition {
  readonly action: WorkspaceButtonAction;
  readonly disableIf?: string;
  readonly id: string;
  readonly label: string;
  /** The actor needs one of these roles. */
  readonly requireRole?: readonly string[];
}

/** What `planWorkspaceButtonExecution` needs. The caller loads `targetDoc` and checks the access to it. */
export interface PlanWorkspaceButtonInput {
  readonly actorRoles?: readonly string[];
  readonly allowLockedOverride?: boolean;
  readonly button: WorkspaceButtonDefinition;
  readonly contextDocs?: readonly SupertagDocumentRecord[];
  readonly formulaLimits?: InlineFormulaLimits;
  readonly newDocId?: string;
  readonly registry: SupertagSchemaRegistry;
  readonly sourceDoc: SupertagDocumentRecord;
  readonly targetDoc?: SupertagDocumentRecord;
}

/** The document that a click creates or changes, or why the click is refused. */
export interface PlanWorkspaceButtonResult {
  readonly createdDoc?: SupertagDocumentRecord;
  readonly errorCode?:
    | 'button-disabled'
    | 'field-locked'
    | 'forbidden-key'
    | 'invalid-action'
    | 'role-denied'
    | 'schema-locked'
    | 'target-missing'
    | 'validation-failed';
  readonly errorMessage?: string;
  readonly nextTargetDoc?: SupertagDocumentRecord;
  readonly ok: boolean;
  readonly targetDocId?: string;
}

/** Whether a button is off now. A formula that fails turns it off. */
export const evaluateWorkspaceButtonDisabled = (
  { disableIf }: WorkspaceButtonDefinition,
  context: InlineFormulaContext,
  limits?: InlineFormulaLimits
): Readonly<{ disabled: boolean; error?: string; reason?: string }> => {
  if (!disableIf?.trim()) return { disabled: false };
  const result = evaluateInlineFormula(disableIf, context, limits);
  if (!result.ok) {
    return {
      disabled: true,
      error: result.errorMessage,
      reason: result.errorCode,
    };
  }
  return result.value
    ? { disabled: true, reason: 'disableIf-true' }
    : { disabled: false };
};

/** Plans what a click does. It checks the role and `disableIf` first, and the schemas of the result last. */
export const planWorkspaceButtonExecution = (
  input: PlanWorkspaceButtonInput
): PlanWorkspaceButtonResult => {
  const { allowLockedOverride, button, registry, sourceDoc } = input;
  const { action, requireRole } = button;
  if (
    requireRole?.length &&
    !requireRole.some((role) => input.actorRoles?.includes(role))
  ) {
    return refuse(
      'role-denied',
      `Actor lacks required role for button "${button.id}".`
    );
  }
  const { disabled, error } = evaluateWorkspaceButtonDisabled(
    button,
    { currentDoc: sourceDoc, docs: input.contextDocs ?? [sourceDoc], registry },
    input.formulaLimits
  );
  if (disabled) {
    return refuse(
      'button-disabled',
      error ?? `Button "${button.id}" is currently disabled.`
    );
  }
  /** Lets a document through when its schemas allow it. */
  const admit = (
    doc: SupertagDocumentRecord,
    as: 'createdDoc' | 'nextTargetDoc'
  ): PlanWorkspaceButtonResult => {
    const { issues, ok } = evaluateDocumentAgainstSchemas(doc, registry);
    return ok
      ? { [as]: doc, ok, targetDocId: doc.docId }
      : refuse('validation-failed', issues[0].message);
  };

  if (action.kind === 'createDoc') {
    const properties: Record<string, SupertagScalarValue> = {};
    for (const [raw, value] of Object.entries(action.properties ?? {})) {
      const key = normalizePropertyKey(raw);
      if (!key) {
        return refuse(
          'forbidden-key',
          `Invalid property key "${raw}" in createDoc button.`
        );
      }
      properties[key] = value;
    }
    const id = `${sourceDoc.docId}:${button.id}:${action.title}`;
    return admit(
      {
        docId: input.newDocId ?? `doc-${fnv1aHex8(id)}`,
        properties,
        supertags: normalizeSupertagIds(action.supertags),
        title: action.title.trim() || 'Untitled',
      },
      'createdDoc'
    );
  }

  const isElsewhere =
    action.targetDocId && action.targetDocId !== sourceDoc.docId;
  const target = input.targetDoc ?? (isElsewhere ? undefined : sourceDoc);
  if (!target) {
    return refuse(
      'target-missing',
      `Target document "${action.targetDocId}" was not found.`
    );
  }

  if (action.kind === 'setProperty' || action.kind === 'toggleProperty') {
    const field = normalizePropertyKey(action.field);
    if (!field) {
      return refuse('forbidden-key', `Invalid property key "${action.field}".`);
    }
    const patched = planSupertagCellPatch({
      allowLockedOverride,
      doc: target,
      field,
      nextValue:
        action.kind === 'setProperty'
          ? action.value
          : !propertyReader(registry)(target, field).value,
      registry,
    });
    if (!patched.ok) {
      const { errorCode, errorMessage = '' } = patched;
      return refuse(
        errorCode === 'field-locked' ? errorCode : 'validation-failed',
        errorMessage
      );
    }
    return {
      nextTargetDoc: patched.nextDoc,
      ok: true,
      targetDocId: target.docId,
    };
  }

  if (action.kind !== 'addSupertag' && action.kind !== 'removeSupertag') {
    return refuse('invalid-action', 'Unsupported workspace button action.');
  }
  const tag = normalizeSupertagId(action.tag);
  if (!tag) {
    return refuse('invalid-action', `Invalid supertag "${action.tag}".`);
  }
  const isAdding = action.kind === 'addSupertag';
  const schema = resolveEffectiveDocSchema(target.supertags, registry);
  // Without the supertag, its locks would be gone as well.
  const isHeld = !isAdding && (schema.locked || schema.lockedFields.length > 0);
  if (!allowLockedOverride && (target.locked || isHeld)) {
    return refuse(
      'schema-locked',
      `Cannot ${action.kind} on locked document or schema.`
    );
  }
  const kept = target.supertags.filter((id) => normalizeSupertagId(id) !== tag);
  return admit(
    {
      ...target,
      supertags: normalizeSupertagIds(isAdding ? [...kept, tag] : kept),
    },
    'nextTargetDoc'
  );
};
