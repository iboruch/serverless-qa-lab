// Runs against the real deployed stack: IAM, event shapes, retries and the DLQ only exist in AWS.
import { DeleteMessageCommand, ReceiveMessageCommand, SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { randomUUID } from "node:crypto";
import { stackOutputs, waitFor } from "../outputs";

jest.setTimeout(180_000);

const out = stackOutputs();
const sqs = new SQSClient({});
const api = (p: string, init?: RequestInit) =>
  fetch(`${out.ApiUrl}${p}`, { ...init, headers: { "content-type": "application/json" } });

const orderMessage = (sku = "A1") => ({ orderId: randomUUID(), sku, qty: 1, createdAt: new Date().toISOString() });

async function getOrder(id: string) {
  const res = await api(`/orders/${id}`);
  return res.status === 200 ? await res.json() : undefined;
}

/** Drains a queue for `ms` and returns the bodies that match. Deletes what it reads (test-only queues). */
async function collect(queueUrl: string, match: (body: any) => boolean, ms: number) {
  const found: any[] = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const { Messages = [] } = await sqs.send(
      new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 2 }),
    );
    for (const m of Messages) {
      const body = JSON.parse(m.Body!);
      if (match(body)) found.push(body);
      await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle! }));
    }
  }
  return found;
}

test("POST /orders is processed asynchronously end to end", async () => {
  const res = await api("/orders", { method: "POST", body: JSON.stringify({ sku: "INT-1", qty: 3 }) });
  expect(res.status).toBe(202);
  const { orderId } = await res.json();

  const order = await waitFor(() => getOrder(orderId), 30_000);
  expect(order).toMatchObject({ orderId, sku: "INT-1", qty: 3, status: "PROCESSED" });
});

test("invalid input gets a 400, not a 5xx", async () => {
  const res = await api("/orders", { method: "POST", body: JSON.stringify({ sku: "bad sku", qty: 0 }) });
  expect(res.status).toBe(400);
  expect((await res.json()).errors).toHaveLength(2);
});

test("unknown and malformed ids", async () => {
  expect((await api(`/orders/${randomUUID()}`)).status).toBe(404);
  expect((await api("/orders/not-a-uuid")).status).toBe(400);
});

test("the same message delivered twice produces one order and one event", async () => {
  const msg = orderMessage("DUP");
  for (let i = 0; i < 2; i++) {
    await sqs.send(new SendMessageCommand({ QueueUrl: out.QueueUrl, MessageBody: JSON.stringify(msg) }));
  }
  await waitFor(() => getOrder(msg.orderId), 30_000);

  const events = await collect(out.TapQueueUrl, (e) => e["detail-type"] === "OrderProcessed" && e.detail?.orderId === msg.orderId, 15_000);
  expect(events).toHaveLength(1);
  expect(events[0].source).toBe("lab.orders");
});

test("a message that keeps failing ends up in the DLQ after 3 attempts", async () => {
  const msg = orderMessage("FAIL");
  await sqs.send(new SendMessageCommand({ QueueUrl: out.QueueUrl, MessageBody: JSON.stringify(msg) }));

  // 3 receives x 10 s visibility timeout, plus batching: allow up to ~2 minutes.
  const inDlq = await waitFor(async () => {
    const hits = await collect(out.DlqUrl, (b) => b.orderId === msg.orderId, 5_000);
    return hits.length ? hits : undefined;
  }, 150_000, 0);
  expect(inDlq).toHaveLength(1);
  expect(await getOrder(msg.orderId)).toBeUndefined();
});
