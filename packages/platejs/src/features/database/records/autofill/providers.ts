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

const CUSTOM_TRANSLATION_PREVIEW_MESSAGE =
  'Scripted preview — connect an AI provider for custom text translation';

const PREVIEW_PRESET_TRANSLATIONS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  french: {
    'customer workshop ready with live self-hosted sync demo':
      'Atelier client prêt avec démo de synchronisation auto-hébergée en direct.',
    'enterprise expansion launch ready for review':
      "Lancement d'expansion entreprise prêt pour relecture.",
    'enterprise renewal ready after security review sign-off':
      'Renouvellement entreprise prêt après validation de la revue de sécurité.',
    'multi-region enterprise launch expansion on cloudflare workers':
      'Expansion multi-régions sur Cloudflare Workers pour le lancement entreprise.',
    'urgent compliance dry run with zero-egress firewall probes':
      'Test de conformité urgent avec sondes pare-feu sans sortie externe.',
    'urgent launch migration awaiting sso policy verification':
      'Migration de lancement urgente en attente de vérification de la politique SSO.',
  },
  german: {
    'customer workshop ready with live self-hosted sync demo':
      'Kundenworkshop mit Live-Demo für selbst gehostete Synchronisierung bereit.',
    'enterprise expansion launch ready for review':
      'Start der Unternehmenserweiterung bereit zur Prüfung.',
    'enterprise renewal ready after security review sign-off':
      'Unternehmensverlängerung nach Freigabe der Sicherheitsprüfung bereit.',
    'multi-region enterprise launch expansion on cloudflare workers':
      'Multiregionale Unternehmenserweiterung auf Cloudflare Workers.',
    'urgent compliance dry run with zero-egress firewall probes':
      'Dringender Compliance-Testlauf mit Firewall-Prüfungen ohne Datenabfluss.',
    'urgent launch migration awaiting sso policy verification':
      'Dringende Startmigration wartet auf Prüfung der SSO-Richtlinie.',
  },
  spanish: {
    'customer workshop ready with live self-hosted sync demo':
      'Taller para clientes listo con demostración en vivo de sincronización autoalojada.',
    'enterprise expansion launch ready for review':
      'Lanzamiento de expansión empresarial listo para revisión.',
    'enterprise renewal ready after security review sign-off':
      'Renovación empresarial lista tras la aprobación de la revisión de seguridad.',
    'multi-region enterprise launch expansion on cloudflare workers':
      'Expansión empresarial multirregión en Cloudflare Workers.',
    'urgent compliance dry run with zero-egress firewall probes':
      'Prueba urgente de cumplimiento con sondas de firewall sin salida externa.',
    'urgent launch migration awaiting sso policy verification':
      'Migración de lanzamiento urgente pendiente de verificación de la política SSO.',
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
          const lang = (request.column.targetLanguage ?? 'French')
            .trim()
            .toLowerCase();
          const normalized = joined.trim().toLowerCase();
          const preset = PREVIEW_PRESET_TRANSLATIONS[lang]?.[normalized];
          output = preset ?? CUSTOM_TRANSLATION_PREVIEW_MESSAGE;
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
