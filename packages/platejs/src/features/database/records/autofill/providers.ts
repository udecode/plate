import type { AutofillProvider } from './autofill';

/** Constructs open ai compatible autofill provider from `options` for the edge-safe engine. */
export function createOpenAiCompatibleAutofillProvider(
  options: Readonly<{
    allowInsecureLocalhost?: boolean;
    apiKey: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
    maxResponseBytes?: number;
    model: string;
    timeoutMs?: number;
  }>
): AutofillProvider {
  const baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(
    /\/+$/,
    ''
  );
  const parsed = new URL(baseUrl);
  const isLocalhost =
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (
    parsed.protocol !== 'https:' &&
    !(
      options.allowInsecureLocalhost &&
      isLocalhost &&
      parsed.protocol === 'http:'
    )
  ) {
    throw new Error('BYOK provider baseUrl must use HTTPS.');
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const maxBytes = Math.max(
    4096,
    Math.min(1_048_576, options.maxResponseBytes ?? 262_144)
  );
  const timeoutMs = Math.max(
    1000,
    Math.min(60_000, options.timeoutMs ?? 20_000)
  );

  return {
    id: `openai-compat:${parsed.hostname}`,
    async generate(request) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onOuterAbort = () => controller.abort();
      request.signal?.addEventListener('abort', onOuterAbort, { once: true });

      try {
        const response = await fetchFn(`${baseUrl}/chat/completions`, {
          body: JSON.stringify({
            max_tokens: request.maxOutputTokens,
            messages: [
              { content: request.systemPrompt, role: 'system' },
              { content: request.userPrompt, role: 'user' },
            ],
            model: request.column.model ?? options.model,
            temperature: 0.2,
          }),
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
          },
          method: 'POST',
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`provider-http-${response.status}`);
        }
        const text = await response.text();
        if (text.length > maxBytes) {
          throw new Error('provider-response-too-large');
        }
        const payload = JSON.parse(text) as {
          choices?: Array<{ message?: { content?: string } }>;
          model?: string;
        };
        const content = payload.choices?.[0]?.message?.content;
        if (typeof content !== 'string') {
          throw new Error('provider-missing-content');
        }
        return {
          completionChars: content.length,
          model: payload.model ?? request.column.model ?? options.model,
          output: content,
          promptChars: request.systemPrompt.length + request.userPrompt.length,
        };
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', onOuterAbort);
      }
    },
  };
}

const PREVIEW_TRANSLATIONS: Record<string, Record<string, string>> = {
  french: {
    enterprise: 'entreprise',
    launch: 'lancement',
    migration: 'migration',
    ready: 'prêt',
    renewal: 'renouvellement',
    security: 'sécurité',
    urgent: 'urgent',
  },
  german: {
    enterprise: 'Unternehmen',
    launch: 'Start',
    migration: 'Migration',
    ready: 'bereit',
    renewal: 'Verlängerung',
    security: 'Sicherheit',
    urgent: 'dringend',
  },
  spanish: {
    enterprise: 'empresa',
    launch: 'lanzamiento',
    migration: 'migración',
    ready: 'listo',
    renewal: 'renovación',
    security: 'seguridad',
    urgent: 'urgente',
  },
};

/** Constructs local preview autofill provider for the edge-safe engine. */
export function createLocalPreviewAutofillProvider(): AutofillProvider {
  return {
    id: 'local-preview',
    generate(request) {
      const dataLines = request.userPrompt
        .split('\n')
        .filter((line) => line.includes(':') && !line.startsWith('<<<'));
      const fields = new Map<string, string>();
      for (const line of dataLines) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          fields.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
        }
      }
      const joined = [...fields.values()].filter(Boolean).join(' · ');

      let output = '';
      switch (request.column.mode) {
        case 'summarize': {
          const first = [...fields.values()].find(Boolean) ?? 'Record';
          const rest = [...fields.values()].slice(1).filter(Boolean).join(', ');
          output = rest
            ? `${first}: ${rest.slice(0, 140)}`
            : `Summary: ${first.slice(0, 140)}`;
          break;
        }
        case 'translate': {
          const lang = (request.column.targetLanguage ?? 'French').trim();
          const dict = PREVIEW_TRANSLATIONS[lang.toLowerCase()] ?? {};
          const translated = joined.replace(/\b[A-Za-z]+\b/g, (word) => {
            const mapped = dict[word.toLowerCase()];
            return mapped ?? word;
          });
          output = `[${lang}] ${translated}`;
          break;
        }
        case 'classify': {
          const opts = request.column.options ?? [];
          const lower = joined.toLowerCase();
          const hit =
            opts.find((opt) => lower.includes(opt.toLowerCase())) ??
            (lower.includes('risk') ||
            lower.includes('blocked') ||
            lower.includes('urgent')
              ? opts[0]
              : opts.at(-1)) ??
            'General';
          output = hit;
          break;
        }
        case 'extract': {
          const words = joined
            .split(/[\s,.;:]+/)
            .filter((w) => w.length > 3)
            .slice(0, 4);
          output = words.join(', ') || 'none';
          break;
        }
        case 'custom': {
          const tag = request.column.prompt?.slice(0, 32).trim() || 'AI';
          output = `${tag}: ${joined.slice(0, 140)}`;
          break;
        }
      }

      return Promise.resolve({
        completionChars: output.length,
        costMicros: 40,
        model: 'local-preview',
        output,
        promptChars: request.systemPrompt.length + request.userPrompt.length,
      });
    },
  };
}
