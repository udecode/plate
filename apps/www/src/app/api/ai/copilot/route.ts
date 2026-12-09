import { type NextRequest, NextResponse } from 'next/server';

import { copilotDemoConfig } from '@/lib/ai-chat-demo';
import { postWithEmulatedGateway } from '@/lib/ai-gateway-emulator';
import {
  AI_COPILOT_MAX_BODY_BYTES,
  PREPAID_AI_MODEL,
  consumeByokAiQuota,
  consumePrepaidAiQuota,
  createJsonPostRequest,
  isAiDisabled,
  isValidGatewayModelId,
  readBoundedJsonBody,
} from '@/lib/ai-route-guard';
import { POST as complete } from '@/registry/app/api/ai/copilot/route';

export const maxDuration = 15;

type CopilotRequestBody = {
  apiKey?: string;
  model?: string;
  prompt?: string;
  system?: string;
} & Record<string, unknown>;

export async function POST(request: NextRequest) {
  const parsed = await readBoundedJsonBody<CopilotRequestBody>(
    request,
    AI_COPILOT_MAX_BODY_BYTES
  );

  if (!parsed.ok) {
    return parsed.response;
  }

  const { body } = parsed;
  const userApiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';

  if (userApiKey) {
    if (isAiDisabled()) {
      return NextResponse.json(
        { error: 'AI service is temporarily disabled.' },
        { status: 503 }
      );
    }

    const byokQuota = consumeByokAiQuota(request);

    if (!byokQuota.allowed) {
      return NextResponse.json(
        { error: 'Too many requests. Please try again shortly.' },
        {
          headers: { 'Retry-After': String(byokQuota.retryAfterSeconds) },
          status: 429,
        }
      );
    }

    const requestedModel =
      typeof body.model === 'string' ? body.model.trim() : '';

    if (
      requestedModel &&
      requestedModel !== 'auto' &&
      !isValidGatewayModelId(requestedModel)
    ) {
      return NextResponse.json(
        { error: 'Invalid model identifier.' },
        { status: 400 }
      );
    }

    return complete(
      createJsonPostRequest(request, { ...body, apiKey: userApiKey })
    );
  }

  // Prepaid requests ignore caller-supplied system prompts so anonymous callers
  // cannot repurpose /api/ai/copilot into a custom-prompt endpoint.
  const { system: _ignoredSystem, ...prepaidBody } = body;

  if (typeof prepaidBody.prompt !== 'string' || !prepaidBody.prompt.trim()) {
    return new Response('', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      status: 200,
    });
  }

  const serverApiKey = process.env.AI_GATEWAY_API_KEY?.trim();

  if (
    serverApiKey &&
    !isAiDisabled() &&
    (await consumePrepaidAiQuota(request))
  ) {
    return complete(
      createJsonPostRequest(request, {
        ...prepaidBody,
        apiKey: serverApiKey,
        model: PREPAID_AI_MODEL,
      })
    );
  }

  return postWithEmulatedGateway(
    complete,
    request,
    { ...prepaidBody, model: undefined },
    copilotDemoConfig(prepaidBody)
  );
}
