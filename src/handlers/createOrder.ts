// POST /orders: validate, put the order on SQS, answer 202 right away.
// Long work goes async because API Gateway gives up after ~29 s.
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { randomUUID } from "node:crypto";
import { parseBody, validateOrder, type Order } from "../domain/order";
import { env, json, log } from "./http";

const sqs = new SQSClient({}); // created once per execution environment, reused across invocations

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
  const requestId = event.requestContext?.requestId;
  const result = validateOrder(parseBody(event.body, event.isBase64Encoded));
  if (!result.ok) {
    log("warn", "invalid order", { requestId, errors: result.errors });
    return json(400, { errors: result.errors });
  }

  const order: Order = { orderId: randomUUID(), ...result.value, createdAt: new Date().toISOString() };
  await sqs.send(new SendMessageCommand({ QueueUrl: env("QUEUE_URL"), MessageBody: JSON.stringify(order) }));

  log("info", "order queued", { requestId, orderId: order.orderId });
  return json(202, { orderId: order.orderId, status: "QUEUED" });
};
