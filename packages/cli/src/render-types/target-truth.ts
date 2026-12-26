import type { SchemaTarget } from 'platejs/labs/compiler';

export type TargetTruth = 'always' | 'conditional' | 'never';

export type TargetEvalContext = Readonly<{
  elementGroups?: ReadonlySet<string>;
  elementType?: string;
}>;

const MAX_EXACT_TARGET_ATOMS = 6;

const canonicalTargetAtomKey = (target: SchemaTarget): string => {
  switch (target.kind) {
    case 'type': {
      return `type:${JSON.stringify(target.type)}`;
    }
    case 'types': {
      return `types:${JSON.stringify([...target.types].sort())}`;
    }
    case 'group': {
      return `group:${JSON.stringify(target.group)}`;
    }
    case 'root': {
      return `root:${JSON.stringify(target.root)}`;
    }
    case 'parent': {
      return `parent(${canonicalTargetAtomKey(target.target)})`;
    }
    case 'not': {
      return `not(${canonicalTargetAtomKey(target.target)})`;
    }
    case 'and':
    case 'or': {
      return `${target.kind}(${target.targets
        .map(canonicalTargetAtomKey)
        .sort()
        .join(',')})`;
    }
    default: {
      return '';
    }
  }
};

const collectUnknownTargetAtoms = (
  target: SchemaTarget,
  context: TargetEvalContext,
  atoms: Set<string>
): void => {
  switch (target.kind) {
    case 'type':
    case 'types':
    case 'group': {
      if (context.elementType === undefined) {
        atoms.add(canonicalTargetAtomKey(target));
      }
      return;
    }
    case 'parent':
    case 'root': {
      atoms.add(canonicalTargetAtomKey(target));
      return;
    }
    case 'not': {
      collectUnknownTargetAtoms(target.target, context, atoms);
      return;
    }
    case 'and':
    case 'or': {
      target.targets.forEach((child) =>
        collectUnknownTargetAtoms(child, context, atoms)
      );
    }
  }
};

const evaluateTargetBoolean = (
  target: SchemaTarget,
  context: TargetEvalContext,
  assignment: ReadonlyMap<string, boolean>
): boolean => {
  switch (target.kind) {
    case 'type': {
      return context.elementType !== undefined
        ? target.type === context.elementType
        : (assignment.get(canonicalTargetAtomKey(target)) ?? false);
    }
    case 'types': {
      return context.elementType !== undefined
        ? target.types.includes(context.elementType)
        : (assignment.get(canonicalTargetAtomKey(target)) ?? false);
    }
    case 'group': {
      return context.elementType !== undefined
        ? (context.elementGroups?.has(target.group) ?? false)
        : (assignment.get(canonicalTargetAtomKey(target)) ?? false);
    }
    case 'parent':
    case 'root': {
      return assignment.get(canonicalTargetAtomKey(target)) ?? false;
    }
    case 'not': {
      return !evaluateTargetBoolean(target.target, context, assignment);
    }
    case 'and': {
      return target.targets.every((child) =>
        evaluateTargetBoolean(child, context, assignment)
      );
    }
    case 'or': {
      return target.targets.some((child) =>
        evaluateTargetBoolean(child, context, assignment)
      );
    }
    default: {
      return false;
    }
  }
};

const evaluateTargetKleene = (
  target: SchemaTarget,
  context: TargetEvalContext
): TargetTruth => {
  switch (target.kind) {
    case 'type': {
      if (context.elementType === undefined) return 'conditional';

      return target.type === context.elementType ? 'always' : 'never';
    }
    case 'types': {
      if (context.elementType === undefined) return 'conditional';

      return target.types.includes(context.elementType) ? 'always' : 'never';
    }
    case 'group': {
      if (context.elementType === undefined) return 'conditional';

      return context.elementGroups?.has(target.group) ? 'always' : 'never';
    }
    case 'parent':
    case 'root': {
      return 'conditional';
    }
    case 'not': {
      const inner = evaluateTargetKleene(target.target, context);

      return inner === 'always'
        ? 'never'
        : inner === 'never'
          ? 'always'
          : 'conditional';
    }
    case 'and': {
      let hasConditional = false;

      for (const child of target.targets) {
        const result = evaluateTargetKleene(child, context);

        if (result === 'never') return 'never';
        if (result === 'conditional') hasConditional = true;
      }

      return hasConditional ? 'conditional' : 'always';
    }
    case 'or': {
      let hasConditional = false;

      for (const child of target.targets) {
        const result = evaluateTargetKleene(child, context);

        if (result === 'always') return 'always';
        if (result === 'conditional') hasConditional = true;
      }

      return hasConditional ? 'conditional' : 'never';
    }
    default: {
      return 'conditional';
    }
  }
};

export const evaluateTargetTruth = (
  target: SchemaTarget | null,
  context: TargetEvalContext
): TargetTruth => {
  if (!target) return 'always';
  const atomSet = new Set<string>();

  collectUnknownTargetAtoms(target, context, atomSet);
  const atoms = [...atomSet];

  if (atoms.length > MAX_EXACT_TARGET_ATOMS) {
    return evaluateTargetKleene(target, context);
  }
  const rows = 1 << atoms.length;
  let sawTrue = false;
  let sawFalse = false;
  const assignment = new Map<string, boolean>();

  for (let mask = 0; mask < rows; mask++) {
    for (let index = 0; index < atoms.length; index++) {
      assignment.set(atoms[index], ((mask >> index) & 1) === 1);
    }
    if (evaluateTargetBoolean(target, context, assignment)) {
      sawTrue = true;
    } else {
      sawFalse = true;
    }
    if (sawTrue && sawFalse) return 'conditional';
  }

  return sawTrue ? 'always' : 'never';
};
