import { type NextRequest, NextResponse } from 'next/server';

import { commandDemoConfig } from '@/lib/ai-chat-demo';
import { postWithEmulatedGateway } from '@/lib/ai-gateway-emulator';
import {
  AI_COMMAND_MAX_BODY_BYTES,
  AI_MAX_MESSAGES,
  PREPAID_AI_MODEL,
  consumePrepaidAiQuota,
  createJsonPostRequest,
  isAiDisabled,
  isValidGatewayModelId,
  readBoundedJsonBody,
} from '@/lib/ai-route-guard';
import {
  type AICommandRequestBody,
  POST as command,
} from '@/registry/app/api/ai/command/route';

export async function POST(request: NextRequest) {
  const parsed = await readBoundedJsonBody<
    AICommandRequestBody & Record<string, unknown>
  >(request, AI_COMMAND_MAX_BODY_BYTES);

  if (!parsed.ok) {
    return parsed.response;
  }

  const { body } = parsed;

  if (Array.isArray(body.messages) && body.messages.length > AI_MAX_MESSAGES) {
    return NextResponse.json(
      { error: `Too many messages (maximum ${AI_MAX_MESSAGES}).` },
      { status: 400 }
    );
  }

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

    return command(
      createJsonPostRequest(request, { ...body, apiKey: userApiKey })
    );
  }

  const serverApiKey = process.env.AI_GATEWAY_API_KEY?.trim();

  if (
    serverApiKey &&
    !isAiDisabled() &&
    (await consumePrepaidAiQuota(request))
  ) {
    return command(
      createJsonPostRequest(request, {
        ...body,
        apiKey: serverApiKey,
        model: PREPAID_AI_MODEL,
      })
    );
  }

  return postWithEmulatedGateway(
    command,
    request,
    { ...body, model: undefined },
    commandDemoConfig(body)
  );
}
