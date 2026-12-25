/** Structured fill-in placeholder token embedded inside a reusable prompt template. */
export type PromptSlotSpec = Readonly<{
  defaultValue?: string;
  label?: string;
  name: string;
  options?: readonly string[];
  placeholder?: string;
  required?: boolean;
}>;

/** Extracted occurrence of a declared `{{slot}}` inside a prompt string. */
export type ParsedPromptSlot = Readonly<{
  end: number;
  name: string;
  options?: readonly string[];
  placeholder?: string;
  start: number;
}>;

const buildCodeMask = (message: string): Uint8Array => {
  const mask = new Uint8Array(message.length);
  let i = 0;
  let inFence = false;
  let lineStart = true;

  while (i < message.length) {
    if (lineStart) {
      let lead = i;

      while (
        lead < message.length &&
        lead - i < 3 &&
        message.charCodeAt(lead) === 0x20
      ) {
        lead += 1;
      }

      if (
        message.charCodeAt(lead) === 0x60 &&
        message.charCodeAt(lead + 1) === 0x60 &&
        message.charCodeAt(lead + 2) === 0x60
      ) {
        inFence = !inFence;
        let lineEnd = message.indexOf('\n', i);

        if (lineEnd === -1) lineEnd = message.length;
        mask.fill(1, i, lineEnd);
        i = lineEnd < message.length ? lineEnd + 1 : lineEnd;
        lineStart = true;
        continue;
      }
    }

    if (inFence) {
      let lineEnd = message.indexOf('\n', i);

      if (lineEnd === -1) lineEnd = message.length;
      mask.fill(1, i, lineEnd);
      i = lineEnd < message.length ? lineEnd + 1 : lineEnd;
      lineStart = true;
      continue;
    }

    const ch = message.charCodeAt(i);

    if (ch === 0x0a) {
      lineStart = true;
      i += 1;
      continue;
    }

    lineStart = false;

    if (ch === 0x5c) {
      i += 2;
      continue;
    }

    if (ch === 0x60) {
      let tickEnd = i + 1;

      while (tickEnd < message.length && message.charCodeAt(tickEnd) === 0x60) {
        tickEnd += 1;
      }

      const delim = '`'.repeat(tickEnd - i);
      const closeIdx = message.indexOf(delim, tickEnd);

      if (closeIdx !== -1) {
        mask.fill(1, i, closeIdx + delim.length);
        i = closeIdx + delim.length;
        continue;
      }

      i = tickEnd;
      continue;
    }

    i += 1;
  }

  return mask;
};

/**
 * Extracts only declared prompt slots (`specs`) outside inline code and code
 * fences so pasted Jinja (`{{ name|upper }}`), Go (`{{ .Name }}`), and GitHub
 * Actions (`${{ secrets.X }}`) templates stay untouched.
 */
export function extractPromptSlots(
  message: string,
  specs: readonly PromptSlotSpec[]
): readonly ParsedPromptSlot[] {
  if (specs.length === 0 || !message.includes('{{')) {
    return Object.freeze([]);
  }

  const specByName = new Map<string, PromptSlotSpec>();

  for (const spec of specs) {
    if (spec.name.trim().length > 0) {
      specByName.set(spec.name, spec);
    }
  }

  if (specByName.size === 0) return Object.freeze([]);

  const codeMask = buildCodeMask(message);
  const out: ParsedPromptSlot[] = [];
  let cursor = 0;

  while (cursor + 4 <= message.length) {
    const open = message.indexOf('{{', cursor);

    if (open === -1) break;

    if (
      codeMask[open] === 1 ||
      (open > 0 && message.charCodeAt(open - 1) === 0x24)
    ) {
      cursor = open + 2;
      continue;
    }

    const close = message.indexOf('}}', open + 2);

    if (close === -1) break;

    const inner = message.slice(open + 2, close);

    if (inner.includes('\n') || inner.includes('{')) {
      cursor = open + 2;
      continue;
    }

    let rawName = inner;
    let inlinePlaceholder: string | undefined;
    let inlineOptions: readonly string[] | undefined;

    const pipeIdx = inner.indexOf('|');
    const colonIdx = inner.indexOf(':');

    if (pipeIdx !== -1 && (colonIdx === -1 || pipeIdx < colonIdx)) {
      rawName = inner.slice(0, pipeIdx);
      const opts = inner
        .slice(pipeIdx + 1)
        .split('|')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);

      if (opts.length > 0) inlineOptions = Object.freeze(opts);
    } else if (colonIdx !== -1) {
      rawName = inner.slice(0, colonIdx);
      const placeholder = inner.slice(colonIdx + 1).trim();

      if (placeholder.length > 0) inlinePlaceholder = placeholder;
    }

    const name = rawName.trim();
    const spec = specByName.get(name);

    if (spec) {
      out.push(
        Object.freeze({
          end: close + 2,
          name: spec.name,
          ...(spec.options || inlineOptions
            ? { options: spec.options ?? inlineOptions }
            : {}),
          ...(spec.placeholder || inlinePlaceholder
            ? { placeholder: spec.placeholder ?? inlinePlaceholder }
            : {}),
          start: open,
        })
      );
      cursor = close + 2;
      continue;
    }

    cursor = open + 2;
  }

  return Object.freeze(out);
}

const escapeSlotPlainText = (value: string): string =>
  value.replace(/<(\/?)(mention|cite|ref)\b/gi, '&lt;$1$2');

/**
 * Substitutes declared prompt slots as plain text, escaping `<mention`, `<cite`,
 * and `<ref` inside slot values so filled values can never forge prompt wire tokens.
 * Undeclared `{{...}}` tokens remain verbatim.
 */
export function applyPromptSlotValues(
  message: string,
  values: Readonly<Record<string, string>>,
  specs: readonly PromptSlotSpec[]
): string {
  const slots = extractPromptSlots(message, specs);

  if (slots.length === 0) return message;

  const specByName = new Map(specs.map((spec) => [spec.name, spec]));
  let out = '';
  let lastEnd = 0;

  for (const slot of slots) {
    out += message.slice(lastEnd, slot.start);
    const spec = specByName.get(slot.name);
    const hasOwn = Object.hasOwn(values, slot.name);
    const raw = hasOwn ? values[slot.name] : spec?.defaultValue;

    if (typeof raw === 'string' && raw.length > 0) {
      out += escapeSlotPlainText(raw);
    } else {
      out += message.slice(slot.start, slot.end);
    }
    lastEnd = slot.end;
  }

  out += message.slice(lastEnd);

  return out;
}

/** Validates that every required declared slot present in `message` has a non-empty value. */
export function validatePromptSlots(
  message: string,
  values: Readonly<Record<string, string>>,
  specs: readonly PromptSlotSpec[]
): Readonly<{ missing: readonly string[]; ok: boolean }> {
  const slots = extractPromptSlots(message, specs);

  if (slots.length === 0) {
    return Object.freeze({ missing: Object.freeze([]), ok: true });
  }

  const specByName = new Map(specs.map((spec) => [spec.name, spec]));
  const missingSet = new Set<string>();

  for (const slot of slots) {
    const spec = specByName.get(slot.name);

    if (!spec?.required) continue;

    const hasOwn = Object.hasOwn(values, slot.name);
    const candidate = hasOwn ? values[slot.name] : spec.defaultValue;

    if (typeof candidate !== 'string' || candidate.trim().length === 0) {
      missingSet.add(slot.name);
    }
  }

  const missing = Object.freeze(Array.from(missingSet));

  return Object.freeze({ missing, ok: missing.length === 0 });
}
