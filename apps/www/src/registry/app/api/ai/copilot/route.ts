import { createGateway } from '@ai-sdk/gateway';
import { generateText } from 'ai';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

export async function POST(req: NextRequest) {
  const {
    apiKey: key,
    model = 'gpt-4o-mini',
    prompt,
    system,
  } = await req.json();

  const apiKey = typeof key === 'string' ? key.trim() : '';

  if (!apiKey) {
    return NextResponse.json(
      { error: 'Missing ai gateway API key.' },
      { status: 401 }
    );
  }

  const gateway = createGateway({ apiKey });

  try {
    const result = await generateText({
      abortSignal: req.signal,
      instructions: system,
      maxOutputTokens: 50,
      model: gateway(model.includes('/') ? model : `openai/${model}`),
      prompt,
      temperature: 0.7,
    });

    return NextResponse.json({ text: result.text });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return NextResponse.json(null, { status: 408 });
    }

    return NextResponse.json(
      { error: 'Failed to process AI request' },
      { status: 500 }
    );
  }
}
