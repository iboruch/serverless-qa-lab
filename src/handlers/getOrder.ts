// GET /orders/{id}: 400 for a malformed id, 404 until the worker has processed it.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { isOrderId } from "../domain/order";
import { env, json } from "./http";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
  const id = event.pathParameters?.id;
  if (!isOrderId(id)) return json(400, { errors: ["id must be a UUID"] });

  const { Item } = await ddb.send(new GetCommand({ TableName: env("TABLE_NAME"), Key: { pk: id } }));
  if (!Item) return json(404, { errors: ["order not found"] });

  const { pk, ...order } = Item;
  return json(200, { ...order, orderId: pk });
};
