import { createGateway } from '@ai-sdk/gateway';
import { streamText } from 'ai';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

const MAX_MODEL_ID_LENGTH = 80;
const MODEL_ID_REGEX = /^[a-z0-9._-]+\/[a-z0-9._:-]+$/;
const PREPAID_NO_THINKING_MODEL = 'google/gemini-2.5-flash';
const DEFAULT_COPILOT_SYSTEM_PROMPT = `You are an inline AI writing assistant. Predict and stream the immediate next continuation at the cursor.

The prompt wraps text before the cursor in <prefix>...</prefix> and optional following text in <suffix>...</suffix>.

Rules:
- Continue immediately after the end of <prefix> up to the next punctuation mark (., ,, ;, :, ?, or !).
- Maintain style, tone, and inline Markdown formatting (bold, italic, inline code, links, inline math) when appropriate.
- Do not repeat <prefix> or <suffix>, and never output <prefix> or <suffix> tags.
- CRITICAL: Stay in the same block on a single line. Never output newlines or block syntax (>, #, -, 1., \`\`\`).
- If no context is provided or no continuation makes sense, return an empty response without explanation.`;

const createErrorResponse = (error: unknown, aborted: boolean) => {
  if (aborted || (error instanceof Error && error.name === 'AbortError')) {
    return NextResponse.json(null, { status: 408 });
  }

  const statusCode =
    typeof error === 'object' &&
    error !== null &&
    'statusCode' in error &&
    typeof (error as { statusCode?: unknown }).statusCode === 'number'
      ? (error as { statusCode: number }).statusCode
      : null;

  if (statusCode !== null && statusCode >= 400 && statusCode <= 599) {
    return NextResponse.json(
      { error: 'Failed to process AI request' },
      { status: statusCode }
    );
  }

  return NextResponse.json(
    { error: 'Failed to process AI request' },
    { status: 500 }
  );
};

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;

  try {
    const parsed: unknown = await req.json();

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json(
        { error: 'Invalid request body.' },
        { status: 400 }
      );
    }

    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const rawModel = typeof body.model === 'string' ? body.model.trim() : '';

  if (
    rawModel &&
    rawModel !== 'auto' &&
    (rawModel.length > MAX_MODEL_ID_LENGTH || !MODEL_ID_REGEX.test(rawModel))
  ) {
    return NextResponse.json(
      { error: 'Invalid model identifier.' },
      { status: 400 }
    );
  }

  const model =
    rawModel && rawModel !== 'auto' ? rawModel : 'google/gemini-4-hydrogen';
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  const prompt = typeof body.prompt === 'string' ? body.prompt : '';
  const system =
    typeof body.system === 'string' && body.system.trim()
      ? body.system
      : DEFAULT_COPILOT_SYSTEM_PROMPT;
  const providerOptions =
    model === PREPAID_NO_THINKING_MODEL
      ? { google: { thinkingConfig: { thinkingBudget: 0 } } }
      : undefined;

  if (!apiKey) {
    return NextResponse.json(
      { error: 'Missing ai gateway API key.' },
      { status: 401 }
    );
  }

  const gateway = createGateway({ apiKey });

  try {
    const result = streamText({
      abortSignal: req.signal,
      instructions: system,
      maxOutputTokens: 50,
      model: gateway(model.includes('/') ? model : `openai/${model}`),
      onError: () => {},
      prompt,
      ...(providerOptions ? { providerOptions } : {}),
      temperature: 0.7,
    });

    const reader = result.stream.getReader();
    let firstDelta: string | null = null;

    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      if (value.type === 'error') {
        await reader.cancel().catch(() => {});

        return createErrorResponse(value.error, req.signal.aborted);
      }

      if (value.type === 'text-delta' && value.text.length > 0) {
        firstDelta = value.text;
        break;
      }
    }

    if (firstDelta === null) {
      if (req.signal.aborted) {
        return NextResponse.json(null, { status: 408 });
      }

      return new Response('', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        status: 200,
      });
    }

    const encoder = new TextEncoder();
    const initialDelta = firstDelta;

    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        return reader.cancel();
      },
      async pull(controller) {
        try {
          while (true) {
            const { done, value } = await reader.read();

            if (done) {
              controller.close();

              return;
            }

            if (value.type === 'error') {
              controller.error(
                value.error instanceof Error
                  ? value.error
                  : new Error(String(value.error))
              );

              return;
            }

            if (value.type === 'text-delta' && value.text.length > 0) {
              controller.enqueue(encoder.encode(value.text));

              return;
            }
          }
        } catch (error) {
          controller.error(error);
        }
      },
      start(controller) {
        controller.enqueue(encoder.encode(initialDelta));
      },
    });

    return new Response(stream, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      status: 200,
    });
  } catch (error) {
    return createErrorResponse(error, req.signal.aborted);
  }
}
