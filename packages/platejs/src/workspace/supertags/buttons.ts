import { fnv1aHex8 } from '../values';
import {
  type SupertagDocumentRecord,
  evaluateDocumentAgainstSchemas,
  planSupertagCellPatch,
} from './document';
import {
  type InlineFormulaContext,
  type InlineFormulaLimits,
  evaluateInlineFormula,
} from './formula';
import { resolveEffectiveDocSchema } from './schema';
import {
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  normalizePropertyKey,
  normalizeSupertagId,
} from './schema-types';
import { getEffectiveDocProperty } from './views';

/** Union of 5 workspace button action shapes in the workspace supertags schema, migration, and query engine. */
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

/** Interface defining workspace button definition in the workspace supertags schema, migration, and query engine. */
export interface WorkspaceButtonDefinition {
  readonly action: WorkspaceButtonAction;
  readonly disableIf?: string;
  readonly id: string;
  readonly label: string;
  readonly requireRole?: readonly string[];
}

/** Interface defining plan workspace button input in the workspace supertags schema, migration, and query engine. */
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

/** Interface defining plan workspace button result in the workspace supertags schema, migration, and query engine. */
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

/** Evaluates evaluate workspace button disabled in the workspace supertags schema, migration, and query engine. */
export const evaluateWorkspaceButtonDisabled = (
  button: WorkspaceButtonDefinition,
  context: InlineFormulaContext,
  limits?: InlineFormulaLimits
): Readonly<{ disabled: boolean; error?: string; reason?: string }> => {
  if (!button.disableIf || button.disableIf.trim().length === 0) {
    return { disabled: false };
  }
  const result = evaluateInlineFormula(button.disableIf, context, limits);
  if (!result.ok) {
    return {
      disabled: true,
      error: result.errorMessage ?? 'Button disableIf evaluation failed.',
      reason: result.errorCode ?? 'invalid-syntax',
    };
  }
  return {
    disabled: Boolean(result.value),
    ...(result.value ? { reason: 'disableIf-true' } : {}),
  };
};

/** Evaluates plan workspace button execution in the workspace supertags schema, migration, and query engine. */
export const planWorkspaceButtonExecution = (
  input: PlanWorkspaceButtonInput
): PlanWorkspaceButtonResult => {
  const { button } = input;
  if (button.requireRole && button.requireRole.length > 0) {
    const roles = new Set(input.actorRoles);
    const allowed = button.requireRole.some((role) => roles.has(role));
    if (!allowed) {
      return {
        errorCode: 'role-denied',
        errorMessage: `Actor lacks required role for button "${button.id}".`,
        ok: false,
      };
    }
  }

  const disabled = evaluateWorkspaceButtonDisabled(
    button,
    {
      currentDoc: input.sourceDoc,
      docs: input.contextDocs ?? [input.sourceDoc],
      registry: input.registry,
    },
    input.formulaLimits
  );
  if (disabled.disabled) {
    return {
      errorCode: 'button-disabled',
      errorMessage:
        disabled.error ?? `Button "${button.id}" is currently disabled.`,
      ok: false,
    };
  }

  const { action } = button;
  if (action.kind === 'createDoc') {
    const cleanTags: string[] = [];
    for (const raw of action.supertags) {
      const normalized = normalizeSupertagId(raw);
      if (normalized && !cleanTags.includes(normalized)) {
        cleanTags.push(normalized);
      }
    }
    cleanTags.sort();
    const cleanProps: Record<string, SupertagScalarValue> = {};
    for (const [rawKey, rawVal] of Object.entries(action.properties ?? {})) {
      const key = normalizePropertyKey(rawKey);
      if (!key) {
        return {
          errorCode: 'forbidden-key',
          errorMessage: `Invalid property key "${rawKey}" in createDoc button.`,
          ok: false,
        };
      }
      cleanProps[key] = rawVal;
    }
    const createdDoc: SupertagDocumentRecord = {
      docId:
        input.newDocId ??
        `doc-${fnv1aHex8(`${input.sourceDoc.docId}:${button.id}:${action.title}`)}`,
      properties: cleanProps,
      supertags: cleanTags,
      title: action.title.trim() || 'Untitled',
    };
    const validation = evaluateDocumentAgainstSchemas(
      createdDoc,
      input.registry
    );
    if (!validation.ok) {
      return {
        errorCode: 'validation-failed',
        errorMessage:
          validation.issues[0]?.message ??
          'Created doc failed schema validation.',
        ok: false,
      };
    }
    return {
      createdDoc,
      ok: true,
      targetDocId: createdDoc.docId,
    };
  }

  const targetDoc =
    action.targetDocId && action.targetDocId !== input.sourceDoc.docId
      ? input.targetDoc
      : (input.targetDoc ?? input.sourceDoc);

  if (!targetDoc) {
    return {
      errorCode: 'target-missing',
      errorMessage: `Target document "${action.targetDocId ?? input.sourceDoc.docId}" was not found.`,
      ok: false,
    };
  }

  const priorEffective = resolveEffectiveDocSchema(
    targetDoc.supertags,
    input.registry
  );

  if (action.kind === 'setProperty' || action.kind === 'toggleProperty') {
    const key = normalizePropertyKey(action.field);
    if (!key) {
      return {
        errorCode: 'forbidden-key',
        errorMessage: `Invalid property key "${action.field}".`,
        ok: false,
      };
    }
    const current = getEffectiveDocProperty(
      targetDoc,
      key,
      input.registry
    ).value;
    const nextValue: SupertagScalarValue =
      action.kind === 'toggleProperty' ? !current : action.value;
    const patched = planSupertagCellPatch({
      allowLockedOverride: input.allowLockedOverride,
      doc: targetDoc,
      field: key,
      nextValue,
      registry: input.registry,
    });
    if (!patched.ok || !patched.nextDoc) {
      return {
        errorCode:
          patched.errorCode === 'field-locked'
            ? 'field-locked'
            : patched.errorCode === 'forbidden-key'
              ? 'forbidden-key'
              : 'validation-failed',
        errorMessage: patched.errorMessage,
        ok: false,
      };
    }
    return {
      nextTargetDoc: patched.nextDoc,
      ok: true,
      targetDocId: targetDoc.docId,
    };
  }

  if (action.kind === 'addSupertag' || action.kind === 'removeSupertag') {
    const tag = normalizeSupertagId(action.tag);
    if (!tag) {
      return {
        errorCode: 'invalid-action',
        errorMessage: `Invalid supertag "${action.tag}".`,
        ok: false,
      };
    }
    if (
      !input.allowLockedOverride &&
      (targetDoc.locked ||
        (action.kind === 'removeSupertag' &&
          (priorEffective.locked || priorEffective.lockedFields.length > 0)))
    ) {
      return {
        errorCode: 'schema-locked',
        errorMessage: `Cannot ${action.kind} on locked document or schema.`,
        ok: false,
      };
    }
    const nextTags = new Set(
      targetDoc.supertags.map(normalizeSupertagId).filter(Boolean)
    );
    if (action.kind === 'addSupertag') nextTags.add(tag);
    else nextTags.delete(tag);

    const nextTargetDoc: SupertagDocumentRecord = {
      ...targetDoc,
      supertags: [...nextTags].sort(),
    };
    const validation = evaluateDocumentAgainstSchemas(
      nextTargetDoc,
      input.registry
    );
    if (!validation.ok) {
      return {
        errorCode: 'validation-failed',
        errorMessage:
          validation.issues[0]?.message ??
          'Target document failed schema validation.',
        ok: false,
      };
    }
    return {
      nextTargetDoc,
      ok: true,
      targetDocId: targetDoc.docId,
    };
  }

  return {
    errorCode: 'invalid-action',
    errorMessage: 'Unsupported workspace button action.',
    ok: false,
  };
};
