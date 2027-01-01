const HAS_COMBINATOR = /[\s>+~]/u;

const HAS_NARROWING = /[.#[]|^[a-z]/iu;

const HAS_ROOT_COMPOUND = /^(?:html|body|:root)(?![\w-])/iu;

const HAS_GROUP_PREFIX = /(?:^|:)(?:group|peer)-$/u;

const HAS_ANCESTOR_PREFIX = /(?:^|:)in-$/u;

const HAS_ATTR_PREFIX = /(?:^|:)(?:data|aria)-$/u;

const HAS_GROUP_HAS_PREFIX = /(?:^|:)(?:group|peer)-has-$/u;

const HAS_SIBLING_TARGET = /^\s*[~+]\s*&/u;

const HAS_NEGATED_POSITION = /:not\([^()]*:(?:empty|(?:first|last|only|nth)-)/u;

const HAS_QUOTED = /(["'])(?:\\.|(?!\1).)*\1/gu;

const HAS_VARIANT_END = /^(?:\/[\w-]+)?:/u;

const extractVariantGroups = (token) => {
  const groups = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === '[') {
      if (depth === 0) start = i + 1;
      depth += 1;
    } else if (ch === ']' && depth > 0) {
      depth -= 1;
      if (depth === 0 && HAS_VARIANT_END.test(token.slice(i + 1))) {
        const prefix = token.slice(0, start - 1);
        if (HAS_ATTR_PREFIX.test(prefix)) continue;
        const group = token.slice(start, i);
        const relative = group
          .toLowerCase()
          .replace(HAS_QUOTED, '""')
          .replaceAll('_', ' ');
        groups.push({ group, prefix, relative });
      }
    }
  }
  return groups;
};

const closingParenIndex = (selector, open) => {
  let depth = 0;
  for (let i = open; i < selector.length; i += 1) {
    if (selector[i] === '(') {
      depth += 1;
    } else if (selector[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return selector.length;
};

const isWrapperSubject = (selector, from) => {
  let depth = 0;
  for (let i = from; i < selector.length; i += 1) {
    const ch = selector[i] ?? '';
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      if (depth === 0) return true;
      depth -= 1;
    } else if (depth > 0) continue;
    else if (ch === ',') return true;
    else if (HAS_COMBINATOR.test(ch)) {
      const next = selector.slice(i).trimStart()[0];
      if (
        /\s/u.test(ch) &&
        (next === undefined || next === ')' || next === ',')
      ) {
        continue;
      }
      return false;
    }
  }
  return true;
};

const extractHasCompounds = (selector) => {
  const compounds = [];
  let idx = selector.indexOf(':has(');
  while (idx !== -1) {
    let compound = '';
    let parenDepth = 0;
    let bracketDepth = 0;
    let subjectEnd = closingParenIndex(selector, idx + ':has'.length) + 1;
    let skippingBranch = false;
    for (let pos = idx - 1; pos >= 0; pos -= 1) {
      const ch = selector[pos] ?? '';
      if (ch === ']') bracketDepth += 1;
      else if (ch === '[') {
        if (bracketDepth > 0) bracketDepth -= 1;
      } else if (bracketDepth === 0 && ch === ')') parenDepth += 1;
      else if (bracketDepth === 0 && ch === '(') {
        if (parenDepth > 0) parenDepth -= 1;
        else {
          if (!isWrapperSubject(selector, subjectEnd)) break;
          skippingBranch = false;
          subjectEnd = closingParenIndex(selector, pos) + 1;
        }
      } else if (bracketDepth === 0 && parenDepth === 0 && ch === ',') {
        skippingBranch = true;
        continue;
      } else if (
        bracketDepth === 0 &&
        parenDepth === 0 &&
        !skippingBranch &&
        HAS_COMBINATOR.test(ch)
      ) {
        break;
      }
      if (!skippingBranch) compound = ch + compound;
    }
    compounds.push(compound);
    idx = selector.indexOf(':has(', idx + 1);
  }
  return compounds;
};

const stripNotWrappers = (compound) => {
  let out = '';
  for (let i = 0; i < compound.length; i += 1) {
    if (!compound.startsWith(':not(', i)) {
      out += compound[i];
      continue;
    }
    let depth = 0;
    for (i += ':not'.length; i < compound.length; i += 1) {
      if (compound[i] === '(') {
        depth += 1;
      } else if (compound[i] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
  }
  return out;
};

const findUnscopedHasVariants = (text) => {
  if (!text.toLowerCase().includes(':has(')) return [];
  const offenders = [];
  for (const token of text.split(/\s+/u)) {
    for (const { group, prefix, relative } of extractVariantGroups(token)) {
      const owner = HAS_GROUP_PREFIX.test(prefix) ? '.group' : '.self';
      const selector = HAS_ANCESTOR_PREFIX.test(prefix)
        ? `:is(${relative.replaceAll('&', '*')}) .self`
        : relative.includes('&')
          ? relative.replaceAll('&', owner)
          : `${owner}:is(${relative})`;
      const unscoped = extractHasCompounds(selector).some((compound) => {
        const anchor = stripNotWrappers(compound);
        return !HAS_NARROWING.test(anchor) || HAS_ROOT_COMPOUND.test(anchor);
      });
      if (unscoped) offenders.push(`[${group}]`);
    }
  }
  return offenders;
};

const extractSiblingCompounds = (selector) => {
  const compounds = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i] ?? '';
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (depth > 0) continue;
    else if (HAS_SIBLING_TARGET.test(selector.slice(i))) {
      compounds.push(selector.slice(start, i));
    } else if (ch === ',' || HAS_COMBINATOR.test(ch)) {
      start = i + 1;
    }
  }
  return compounds;
};

const extractHasArguments = (compound) =>
  [...compound.matchAll(/:has\(/gu)].map(({ index }) =>
    compound.slice(index, closingParenIndex(compound, index + ':has'.length))
  );

const findNegatedPositionVariants = (text) => {
  if (!text.toLowerCase().includes(':not(')) return [];
  const offenders = [];
  for (const token of text.split(/\s+/u)) {
    for (const { group, prefix, relative } of extractVariantGroups(token)) {
      const args = HAS_GROUP_HAS_PREFIX.test(prefix)
        ? [relative]
        : extractSiblingCompounds(relative).flatMap(extractHasArguments);
      if (args.some((arg) => HAS_NEGATED_POSITION.test(arg))) {
        offenders.push(`${prefix}[${group}]`);
      }
    }
  }
  return offenders;
};

export const noUnscopedHas = {
  create(context) {
    const check = (node, text) => {
      for (const variant of findUnscopedHasVariants(text)) {
        context.report({
          data: { variant },
          messageId: 'unscopedHas',
          node,
        });
      }
      for (const variant of findNegatedPositionVariants(text)) {
        context.report({
          data: { variant },
          messageId: 'negatedPosition',
          node,
        });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow Tailwind arbitrary variants with an unanchored or root-anchored :has(), or a negated positional pseudo inside group/peer/sibling :has().',
    },
    messages: {
      negatedPosition:
        'Rewrite {{variant}} without a negated :empty/:first-child/:last-child/:only-child/:nth-* pseudo (baselined in this file: {{baselined}}). Negated positional selectors inside group/peer/sibling :has() trigger full-page WebKit restyles on child mutations.',
      unscopedHas:
        'Anchor `:has()` in {{variant}} to a class, attribute, id, or tag below the document root (baselined in this file: {{baselined}}). Unanchored `:has()` forces Blink to invalidate styles across ancestors on every DOM edit.',
    },
    type: 'problem',
  },
};
