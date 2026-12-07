import {
  type InlineFormulaContext,
  type InlineFormulaEvalResult,
  type InlineFormulaLimits,
  type InlineFormulaValue,
  type PlanWorkspaceButtonInput,
  type PlanWorkspaceButtonResult,
  type RedactedSupertagDocResult,
  type SupertagDocumentRecord,
  type SupertagFieldDefinition,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  type WorkspaceButtonDefinition,
  fnv1aHex8,
  normalizePropertyKey,
  normalizeSupertagId,
  normalizeZero,
  utf8ByteLength,
} from './supertags-01';
import {
  expandSupertagDescendants,
  resolveEffectiveDocSchema,
} from './supertags-02';
import { evaluateDocumentAgainstSchemas } from './supertags-03';
import { getEffectiveDocProperty } from './supertags-04';
import {
  type FormulaAst,
  FormulaLimitError,
  formatFormulaValue,
  parseFormulaAst,
  planSupertagCellPatch,
  resolveFormulaLimits,
  tokenizeFormula,
} from './supertags-05';

/** Evaluates evaluate inline formula in the workspace supertags schema, migration, and query engine. */
export const evaluateInlineFormula = (
  expression: string,
  context: InlineFormulaContext,
  limitsInput?: InlineFormulaLimits
): InlineFormulaEvalResult => {
  const limits = resolveFormulaLimits(limitsInput);
  const raw = typeof expression === 'string' ? expression.trim() : '';
  const stripped = raw.startsWith('=') ? raw.slice(1).trim() : raw;

  if (stripped.length === 0) {
    return {
      errorCode: 'invalid-syntax',
      errorMessage: 'Formula expression is empty.',
      formatted: '',
      ok: false,
      stepsUsed: 0,
      value: null,
    };
  }
  if (stripped.length > limits.maxExpressionLength) {
    return {
      errorCode: 'limit-exceeded',
      errorMessage: `Formula length exceeds ${limits.maxExpressionLength} characters.`,
      formatted: '',
      ok: false,
      stepsUsed: 0,
      value: null,
    };
  }

  const cycleKey = context.currentDoc
    ? `${context.currentDoc.docId}:${stripped}`
    : stripped;
  if (context.visited?.has(cycleKey)) {
    return {
      errorCode: 'cycle',
      errorMessage: 'Formula evaluation cycle detected.',
      formatted: '',
      ok: false,
      stepsUsed: 0,
      value: null,
    };
  }

  let stepsUsed = 0;
  const chargeStep = (amount = 1): void => {
    stepsUsed += amount;
    if (stepsUsed > limits.maxSteps) {
      throw new FormulaLimitError(
        'limit-exceeded',
        'Formula step budget exceeded.'
      );
    }
  };

  const readDocProp = (
    doc: SupertagDocumentRecord | undefined,
    field: string
  ): InlineFormulaValue => {
    if (!doc) return null;
    if (field === 'title') return doc.title;
    if (field === 'docId') return doc.docId;
    if (Object.hasOwn(doc.properties, field)) {
      const val = doc.properties[field];
      if (Array.isArray(val)) return val.join(', ');
      return (val ?? null) as InlineFormulaValue;
    }
    if (context.registry) {
      const effective = resolveEffectiveDocSchema(
        doc.supertags,
        context.registry
      );
      const def = effective.fields[field];
      if (def && def.defaultValue !== undefined) {
        return Array.isArray(def.defaultValue)
          ? def.defaultValue.join(', ')
          : (def.defaultValue as InlineFormulaValue);
      }
    }
    return null;
  };

  const evalNode = (
    node: FormulaAst,
    rowDoc: SupertagDocumentRecord | undefined
  ): InlineFormulaValue => {
    chargeStep(1);
    switch (node.kind) {
      case 'literal': {
        return node.value;
      }
      case 'prop': {
        if (node.object === 'this') {
          return readDocProp(context.currentDoc, node.field);
        }
        if (node.object === 'row') {
          return readDocProp(rowDoc ?? context.currentDoc, node.field);
        }
        throw new FormulaLimitError(
          'forbidden-ident',
          `Unknown formula object "${node.object}".`
        );
      }
      case 'unary': {
        const val = evalNode(node.operand, rowDoc);
        if (node.op === '!') return !val;
        if (node.op === '-') {
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new FormulaLimitError(
              'type-error',
              'Unary "-" requires a number.'
            );
          }
          return normalizeZero(-val);
        }
        throw new FormulaLimitError(
          'invalid-syntax',
          `Unknown unary op "${node.op}".`
        );
      }
      case 'binary': {
        if (node.op === 'and') {
          const left = evalNode(node.left, rowDoc);
          if (!left) return false;
          return Boolean(evalNode(node.right, rowDoc));
        }
        if (node.op === 'or') {
          const left = evalNode(node.left, rowDoc);
          if (left) return true;
          return Boolean(evalNode(node.right, rowDoc));
        }
        const left = evalNode(node.left, rowDoc);
        const right = evalNode(node.right, rowDoc);
        switch (node.op) {
          case '==': {
            return left === right;
          }
          case '!=': {
            return left !== right;
          }
          case '<': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left < right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left < right;
            }
            return false;
          }
          case '<=': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left <= right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left <= right;
            }
            return false;
          }
          case '>': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left > right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left > right;
            }
            return false;
          }
          case '>=': {
            if (typeof left === 'number' && typeof right === 'number') {
              return left >= right;
            }
            if (typeof left === 'string' && typeof right === 'string') {
              return left >= right;
            }
            return false;
          }
          case '+':
          case '-':
          case '*':
          case '/': {
            if (typeof left !== 'number' || typeof right !== 'number') {
              throw new FormulaLimitError(
                'type-error',
                `Operator "${node.op}" requires numeric operands.`
              );
            }
            if (node.op === '/' && right === 0) {
              throw new FormulaLimitError('div-zero', 'Division by zero.');
            }
            const res =
              node.op === '+'
                ? left + right
                : node.op === '-'
                  ? left - right
                  : node.op === '*'
                    ? left * right
                    : left / right;
            if (!Number.isFinite(res)) {
              throw new FormulaLimitError('type-error', 'Numeric overflow.');
            }
            return normalizeZero(res);
          }
          default: {
            throw new FormulaLimitError(
              'invalid-syntax',
              `Unknown binary op "${node.op}".`
            );
          }
        }
      }
      case 'call': {
        if (node.callee === 'if') {
          if (node.args.length !== 3) {
            throw new FormulaLimitError(
              'invalid-syntax',
              'if() expects 3 arguments.'
            );
          }
          const cond = evalNode(node.args[0], rowDoc);
          return cond
            ? evalNode(node.args[1], rowDoc)
            : evalNode(node.args[2], rowDoc);
        }
        if (node.callee === 'coalesce') {
          for (const arg of node.args) {
            const val = evalNode(arg, rowDoc);
            if (val !== null && val !== '') return val;
          }
          return null;
        }
        if (node.callee === 'concat') {
          let acc = '';
          for (const arg of node.args) {
            const part = formatFormulaValue(evalNode(arg, rowDoc));
            acc += part;
            if (utf8ByteLength(acc) > limits.maxOutputBytes) {
              throw new FormulaLimitError(
                'limit-exceeded',
                `Formula string output exceeds ${limits.maxOutputBytes} bytes.`
              );
            }
          }
          return acc;
        }
        if (node.callee === 'round') {
          if (node.args.length < 1 || node.args.length > 2) {
            throw new FormulaLimitError(
              'invalid-syntax',
              'round() expects 1 or 2 arguments.'
            );
          }
          const num = evalNode(node.args[0], rowDoc);
          const digits = node.args[1] ? evalNode(node.args[1], rowDoc) : 0;
          if (typeof num !== 'number' || typeof digits !== 'number') {
            throw new FormulaLimitError(
              'type-error',
              'round() expects numeric arguments.'
            );
          }
          const clamped = Math.max(-12, Math.min(12, Math.trunc(digits)));
          const factor = 10 ** clamped;
          const rounded = Math.round(num * factor) / factor;
          if (!Number.isFinite(rounded)) {
            throw new FormulaLimitError('type-error', 'round() overflow.');
          }
          return normalizeZero(rounded);
        }
        if (
          node.callee === 'lower' ||
          node.callee === 'upper' ||
          node.callee === 'len'
        ) {
          if (node.args.length !== 1) {
            throw new FormulaLimitError(
              'invalid-syntax',
              `${node.callee}() expects 1 argument.`
            );
          }
          const val = formatFormulaValue(evalNode(node.args[0], rowDoc));
          if (node.callee === 'len') return val.length;
          return node.callee === 'lower'
            ? val.toLowerCase()
            : val.toUpperCase();
        }
        if (
          node.callee === 'min' ||
          node.callee === 'max' ||
          node.callee === 'sum' ||
          node.callee === 'avg'
        ) {
          const nums: number[] = [];
          for (const arg of node.args) {
            const val = evalNode(arg, rowDoc);
            if (typeof val === 'number' && Number.isFinite(val)) nums.push(val);
          }
          if (nums.length === 0) return node.callee === 'sum' ? 0 : null;
          if (node.callee === 'min') return normalizeZero(Math.min(...nums));
          if (node.callee === 'max') return normalizeZero(Math.max(...nums));
          const sum = nums.reduce((acc, n) => acc + n, 0);
          if (!Number.isFinite(sum)) {
            throw new FormulaLimitError('type-error', 'Numeric overflow.');
          }
          return normalizeZero(node.callee === 'avg' ? sum / nums.length : sum);
        }
        throw new FormulaLimitError(
          'forbidden-ident',
          `Unsupported function "${node.callee}".`
        );
      }
      case 'aggregate': {
        const docs = context.docs ?? [];
        const allowedTags = context.registry
          ? new Set(expandSupertagDescendants(context.registry, node.tag))
          : new Set([node.tag]);
        const nums: number[] = [];
        let matchedCount = 0;

        for (const doc of docs) {
          chargeStep(1);
          const hasTag = doc.supertags.some((t) =>
            allowedTags.has(normalizeSupertagId(t))
          );
          if (!hasTag) continue;
          if (node.where && !evalNode(node.where, doc)) continue;
          matchedCount += 1;
          if (node.aggregate === 'count') continue;
          if (!node.field) {
            throw new FormulaLimitError(
              'invalid-syntax',
              `${node.aggregate}() requires a #tag.field selector.`
            );
          }
          const val = readDocProp(doc, node.field);
          if (typeof val === 'number' && Number.isFinite(val)) {
            nums.push(val);
          }
        }

        if (node.aggregate === 'count') return matchedCount;
        if (nums.length === 0) return node.aggregate === 'sum' ? 0 : null;
        if (node.aggregate === 'min') return normalizeZero(Math.min(...nums));
        if (node.aggregate === 'max') return normalizeZero(Math.max(...nums));
        let sum = 0;
        for (const n of nums) {
          sum += n;
          if (!Number.isFinite(sum)) {
            throw new FormulaLimitError(
              'type-error',
              'Aggregate numeric overflow.'
            );
          }
        }
        return normalizeZero(
          node.aggregate === 'avg' ? sum / nums.length : sum
        );
      }
      default: {
        const exhaustive: never = node;
        throw new FormulaLimitError(
          'invalid-syntax',
          `Unsupported formula node: ${String(exhaustive)}.`
        );
      }
    }
  };

  try {
    const tokens = tokenizeFormula(stripped, limits);
    const ast = parseFormulaAst(tokens, limits);
    const value = evalNode(ast, context.currentDoc);
    const formatted = formatFormulaValue(value);
    if (utf8ByteLength(formatted) > limits.maxOutputBytes) {
      return {
        errorCode: 'limit-exceeded',
        errorMessage: `Formula output exceeds ${limits.maxOutputBytes} bytes.`,
        formatted: '',
        ok: false,
        stepsUsed,
        value: null,
      };
    }
    return {
      formatted,
      ok: true,
      stepsUsed,
      value,
    };
  } catch (error) {
    if (error instanceof FormulaLimitError) {
      return {
        errorCode: error.code,
        errorMessage: error.message,
        formatted: '',
        ok: false,
        stepsUsed,
        value: null,
      };
    }
    return {
      errorCode: 'type-error',
      errorMessage: error instanceof Error ? error.message : String(error),
      formatted: '',
      ok: false,
      stepsUsed,
      value: null,
    };
  }
};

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

// --- Two-world field redaction across SupertagDocumentRecord, EditorDocumentValue, and FTS5 ---
/** Evaluates redact supertag document for viewer in the workspace supertags schema, migration, and query engine. */
export const redactSupertagDocumentForViewer = (
  doc: SupertagDocumentRecord,
  registry: SupertagSchemaRegistry,
  canReadField: (field: string, def?: SupertagFieldDefinition) => boolean
): RedactedSupertagDocResult => {
  const effective = resolveEffectiveDocSchema(doc.supertags, registry);
  const nextProps: Record<string, SupertagScalarValue> = {};
  const redactedFields: string[] = [];

  for (const key of Object.keys(doc.properties).sort()) {
    const def = effective.fields[key];
    if (canReadField(key, def)) {
      const propVal = doc.properties[key];
      if (propVal !== undefined) {
        nextProps[key] = propVal;
      }
    } else {
      redactedFields.push(key);
    }
  }

  return {
    doc: {
      ...doc,
      properties: nextProps,
    },
    redactedFields,
  };
};
