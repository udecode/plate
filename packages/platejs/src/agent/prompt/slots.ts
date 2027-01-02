/** Structured fill-in placeholder token embedded inside a reusable prompt template. */
export type PromptSlotSpec = Readonly<{
  defaultValue?: string;
  label?: string;
  name: string;
  options?: readonly string[];
  placeholder?: string;
  required?: boolean;
}>;

type PromptSlot = Readonly<{
  end: number;
  name: string;
  options?: readonly string[];
  placeholder?: string;
  start: number;
}>;

/** Marks the characters that belong to inline code or a code fence. */
function markCode(message: string): Uint8Array {
  const mask = new Uint8Array(message.length);
  const fence = / {0,3}```/y;
  let i = 0;
  let inFence = false;
  let isLineStart = true;
  while (i < message.length) {
    fence.lastIndex = i;
    const isFence = isLineStart && fence.test(message);
    if (isFence) inFence = !inFence;
    if (isFence || inFence) {
      const next = message.indexOf('\n', i);
      const end = next === -1 ? message.length : next;
      mask.fill(1, i, end);
      i = end + 1;
      isLineStart = true;
      continue;
    }
    const char = message[i];
    isLineStart = char === '\n';
    if (char !== '`') {
      i += char === '\\' ? 2 : 1;
      continue;
    }
    let end = i + 1;
    while (message[end] === '`') end += 1;
    const ticks = message.slice(i, end);
    const close = message.indexOf(ticks, end);
    if (close !== -1) {
      end = close + ticks.length;
      mask.fill(1, i, end);
    }
    i = end;
  }
  return mask;
}

function parseSlot(inner: string) {
  const at = inner.search(/[|:]/);
  if (at === -1) return { name: inner.trim() };
  const rest = inner.slice(at + 1);
  const name = inner.slice(0, at).trim();
  if (inner[at] === ':') return { name, placeholder: rest.trim() || undefined };
  const options = rest.split('|').flatMap((part) => part.trim() || []);
  return { name, options: options.length > 0 ? options : undefined };
}

/**
 * Finds the slots that `specs` declare, outside code. Other uses of braces, such
 * as Jinja, Go and GitHub Actions templates in a pasted text, stay as they are.
 */
export function extractPromptSlots(
  message: string,
  specs: readonly PromptSlotSpec[]
): readonly PromptSlot[] {
  const byName = new Map(
    specs.filter(({ name }) => name.trim()).map((spec) => [spec.name, spec])
  );
  if (byName.size === 0 || !message.includes('{{')) return [];

  const code = markCode(message);
  const slots: PromptSlot[] = [];
  let open = message.indexOf('{{');
  while (open !== -1) {
    let next = open + 2;
    if (code[open] !== 1 && message[open - 1] !== '$') {
      const close = message.indexOf('}}', next);
      if (close === -1) break;
      const inner = message.slice(next, close);
      const inline: Partial<PromptSlot> & { name: string } = parseSlot(inner);
      const spec = /[\n{]/.test(inner) ? undefined : byName.get(inline.name);
      if (spec) {
        const options = spec.options ?? inline.options;
        next = close + 2;
        slots.push({
          end: next,
          name: spec.name,
          ...(options ? { options } : {}),
          ...(spec.placeholder || inline.placeholder
            ? { placeholder: spec.placeholder ?? inline.placeholder }
            : {}),
          start: open,
        });
      }
    }
    open = message.indexOf('{{', next);
  }
  return slots;
}

const slotValue = (
  name: string,
  values: Readonly<Record<string, string>>,
  specs: readonly PromptSlotSpec[]
): string => {
  const value: unknown = Object.hasOwn(values, name)
    ? values[name]
    : specs.findLast((spec) => spec.name === name)?.defaultValue;
  return typeof value === 'string' ? value : '';
};

/**
 * Fills the declared slots with plain text. A value cannot forge a `<mention>`,
 * `<cite>` or `<ref>` tag, and a slot without a value stays in the message.
 */
export function applyPromptSlotValues(
  message: string,
  values: Readonly<Record<string, string>>,
  specs: readonly PromptSlotSpec[]
): string {
  let out = '';
  let from = 0;
  for (const { end, name, start } of extractPromptSlots(message, specs)) {
    const value = slotValue(name, values, specs).replace(
      /<(\/?)(mention|cite|ref)\b/gi,
      '&lt;$1$2'
    );
    out += message.slice(from, start) + (value || message.slice(start, end));
    from = end;
  }
  return out + message.slice(from);
}

/** Lists the required slots of a message that have no value. */
export function validatePromptSlots(
  message: string,
  values: Readonly<Record<string, string>>,
  specs: readonly PromptSlotSpec[]
): Readonly<{ missing: readonly string[]; ok: boolean }> {
  const missing = new Set<string>();
  for (const { name } of extractPromptSlots(message, specs)) {
    const spec = specs.findLast((item) => item.name === name);
    if (spec?.required && !slotValue(name, values, specs).trim()) {
      missing.add(name);
    }
  }
  return { missing: [...missing], ok: missing.size === 0 };
}
