export type CommandArgumentOption = {
  label: string;
  value: string;
};

export type CommandArgument =
  | {
      defaultValue?: string;
      label: string;
      name: string;
      placeholder?: string;
      required?: boolean;
      type: 'text';
    }
  | {
      defaultValue?: string;
      label: string;
      name: string;
      options: readonly CommandArgumentOption[];
      required?: boolean;
      type: 'select';
    };

export type ParameterizedCommandLike = {
  arguments?: readonly CommandArgument[];
  keywords?: readonly string[];
  label: string;
  name?: string;
};

const normalizeToken = (value: string) =>
  value.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Matches a parameterized command prefix followed by whitespace and an inline
 * argument (for example `translate French` -> `{ command, inlineArg: 'French' }`).
 * Callers rank the full query first so multi-word non-parameterized commands
 * such as `Heading 2` or `2 columns` keep exact full-query matching.
 */
export function matchParameterizedCommand<T extends ParameterizedCommandLike>(
  query: string,
  commands: readonly T[]
): { command: T; inlineArg: string } | null {
  const leadingTrimmed = query.trimStart();

  if (!leadingTrimmed || !/\s/.test(leadingTrimmed)) return null;

  const lower = leadingTrimmed.toLowerCase();
  const normalizedQuery = normalizeToken(leadingTrimmed);
  let best: { command: T; inlineArg: string; length: number } | null = null;

  for (const command of commands) {
    if (!command.arguments?.length) continue;

    const candidates = [
      command.name,
      command.label,
      ...(command.keywords ?? []),
    ]
      .filter((value): value is string => Boolean(value?.trim()))
      .map(normalizeToken)
      .filter(Boolean);

    // An exact or prefix match on the command's own label/name/keyword is not
    // an inline argument (for example `translate text` on `Translate text`).
    if (candidates.some((candidate) => candidate.startsWith(normalizedQuery))) {
      continue;
    }

    for (const candidate of candidates) {
      if (
        lower.startsWith(candidate) &&
        leadingTrimmed.length > candidate.length &&
        /\s/.test(leadingTrimmed[candidate.length]) &&
        (!best || candidate.length > best.length)
      ) {
        best = {
          command,
          inlineArg: leadingTrimmed.slice(candidate.length).trim(),
          length: candidate.length,
        };
      }
    }
  }

  return best ? { command: best.command, inlineArg: best.inlineArg } : null;
}

/** Builds initial argument values from defaults plus an optional first-arg prefill. */
export function getCommandDefaultArguments(
  args: readonly CommandArgument[],
  inlineArg = ''
): Record<string, string> {
  const values: Record<string, string> = {};
  const trimmedInline = inlineArg.trim();

  args.forEach((arg, index) => {
    if (index === 0 && trimmedInline) {
      if (arg.type === 'select') {
        const matched = arg.options.find(
          (option) =>
            option.value.toLowerCase() === trimmedInline.toLowerCase() ||
            option.label.toLowerCase() === trimmedInline.toLowerCase()
        );

        if (matched) {
          values[arg.name] = matched.value;

          return;
        }
        values[arg.name] = '';

        return;
      }
      values[arg.name] = trimmedInline;

      return;
    }

    if (arg.defaultValue !== undefined) {
      values[arg.name] = arg.defaultValue;
    } else if (arg.type === 'select') {
      values[arg.name] = arg.options[0]?.value ?? '';
    } else {
      values[arg.name] = '';
    }
  });

  return values;
}

/** Validates typed command argument values against their schema. */
export function validateCommandArguments(
  args: readonly CommandArgument[],
  rawValues: Record<string, string>
):
  | { errors: Record<string, string>; ok: false }
  | { ok: true; values: Record<string, string> } {
  const values: Record<string, string> = {};
  const errors: Record<string, string> = {};

  for (const arg of args) {
    const raw = Object.hasOwn(rawValues, arg.name)
      ? String(rawValues[arg.name] ?? '')
      : '';
    const trimmed = raw.trim();

    if (arg.required && !trimmed) {
      errors[arg.name] = `${arg.label} is required.`;
      continue;
    }

    if (arg.type === 'select') {
      const valid =
        !trimmed || arg.options.some((option) => option.value === trimmed);

      if (!valid) {
        errors[arg.name] = `Choose a valid ${arg.label.toLowerCase()}.`;
        continue;
      }
    }

    values[arg.name] = trimmed;
  }

  if (Object.keys(errors).length > 0) {
    return { errors, ok: false };
  }

  return { ok: true, values };
}
