/** @jsxRuntime classic */
/** @jsx jsx */

import { jsx } from '@platejs/test';

jsx;

const verifySignature = `import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifySignature(body: string, headers: Headers, key: string) {
  const received = Buffer.from(headers.get('webhook-signature') ?? '', 'hex');
  const hmac = createHmac('sha256', key).update(body).digest();

  if (received.length !== hmac.length || !timingSafeEqual(received, hmac)) {
    throw new Error('Invalid webhook-signature: check the endpoint signing secret and send the raw request body');
  }
}`;

const invoicePaid =
  '{"id":"evt_3Qd8LkT2","type":"invoice.paid","created":1766361600,"data":{"object":{"id":"in_1Qd8Lj","customer":"cus_R7yNw2","amount_paid":4900,"currency":"usd","status":"paid"}}}';

const deliveryFlow = `graph LR
  Webhook --> Verify{Valid HMAC?}
  Verify -->|No| Reject[401 Reject]
  Verify -->|Yes| Deliver[Deliver]
  Deliver -->|2xx| Ack[Acknowledge]
  Deliver -->|5xx| Retry[Backoff 1m / 5m / 30m] --> DLQ[Dead-letter Queue]`;

const retryQueue = `from datetime import timedelta

BACKOFF = [timedelta(minutes=m) for m in (1, 5, 30)]


class RetryQueue:
    def __init__(self, store, dead_letters) -> None:
        self.store = store
        self.dead_letters = dead_letters

    def reschedule(self, delivery) -> None:
        if delivery.attempt >= len(BACKOFF):
            self.dead_letters.append(delivery)
            return

        self.store.enqueue(delivery, delay=BACKOFF[delivery.attempt])`;

export const codeBlockValue = (
  <fragment>
    <hheading level={2}>Webhook Delivery Runbook</hheading>
    <hp>
      Verify HMAC signatures, format raw event payloads, and trace retry backoff
      paths.
    </hp>
    <hcodeblock language="typescript" meta='title="webhooks/verify.ts"'>
      {verifySignature}
    </hcodeblock>
    <hcodeblock language="json" meta='title="invoice-paid.json"'>
      {invoicePaid}
    </hcodeblock>
    <hcodeblock language="mermaid" meta='title="delivery-flow.mmd"'>
      {deliveryFlow}
    </hcodeblock>
    <hcodeblock language="python" meta='title="workers/retry_queue.py"'>
      {retryQueue}
    </hcodeblock>
  </fragment>
);
