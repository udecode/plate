import { type NextRequest, NextResponse } from 'next/server';

import { copilotDemoConfig } from '@/lib/ai-chat-demo';
import { postWithEmulatedGateway } from '@/lib/ai-gateway-emulator';
import {
  AI_COPILOT_MAX_BODY_BYTES,
  PREPAID_AI_MODEL,
  consumePrepaidAiQuota,
  createJsonPostRequest,
  isAiDisabled,
  isValidGatewayModelId,
  readBoundedJsonBody,
} from '@/lib/ai-route-guard';
import { POST as complete } from '@/registry/app/api/ai/copilot/route';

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

  const serverApiKey = process.env.AI_GATEWAY_API_KEY?.trim();

  if (
    serverApiKey &&
    !isAiDisabled() &&
    (await consumePrepaidAiQuota(request))
  ) {
    return complete(
      createJsonPostRequest(request, {
        ...body,
        apiKey: serverApiKey,
        model: PREPAID_AI_MODEL,
      })
    );
  }

  return postWithEmulatedGateway(
    complete,
    request,
    { ...body, model: undefined },
    copilotDemoConfig(body)
  );
}
