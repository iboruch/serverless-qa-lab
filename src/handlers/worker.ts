// SQS consumer. Three things worth talking about in an interview:
// 1. Partial batch failures: only the failed messages go back to the queue.
// 2. Idempotency: SQS standard delivers at least once, so a conditional write
//    makes a duplicate message a no-op.
// 3. PutEvents can "succeed" with FailedEntryCount > 0, so check it and throw.
//    Gap: if the write succeeds and PutEvents fails, the retry sees the item and
//    skips the event. The real fix is an outbox (DynamoDB Streams -> EventBridge Pipes).
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import { POISON_SKU, type Order } from "../domain/order";
import { env, log } from "./http";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const eb = new EventBridgeClient({});

export const EVENT_SOURCE = "lab.orders";

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchResponse["batchItemFailures"] = [];
  for (const record of event.Records) {
    try {
      await processOrder(JSON.parse(record.body) as Order);
    } catch (err) {
      log("error", "order failed", {
        messageId: record.messageId,
        receiveCount: record.attributes?.ApproximateReceiveCount,
        error: (err as Error).message,
      });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};

export async function processOrder(order: Order): Promise<"processed" | "duplicate"> {
  if (order.sku === POISON_SKU) throw new Error("simulated downstream failure");

  try {
    await ddb.send(
      new PutCommand({
        TableName: env("TABLE_NAME"),
        Item: { pk: order.orderId, sku: order.sku, qty: order.qty, createdAt: order.createdAt,
                status: "PROCESSED", processedAt: new Date().toISOString() },
        ConditionExpression: "attribute_not_exists(pk)",
      }),
    );
  } catch (err) {
    if ((err as Error).name === "ConditionalCheckFailedException") {
      log("info", "duplicate message ignored", { orderId: order.orderId });
      return "duplicate";
    }
    throw err;
  }

  const res = await eb.send(
    new PutEventsCommand({
      Entries: [{ EventBusName: env("BUS_NAME"), Source: EVENT_SOURCE, DetailType: "OrderProcessed",
                  Detail: JSON.stringify({ orderId: order.orderId, sku: order.sku, qty: order.qty }) }],
    }),
  );
  if (res.FailedEntryCount) throw new Error(`PutEvents failed: ${res.Entries?.[0]?.ErrorCode}`);

  log("info", "order processed", { orderId: order.orderId });
  return "processed";
}
