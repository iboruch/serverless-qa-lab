// Handler tests with the AWS SDK mocked: fast, no AWS account needed.
import { mockClient } from "aws-sdk-client-mock";
import "aws-sdk-client-mock-jest";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import type { APIGatewayProxyEventV2, SQSEvent, SQSRecord } from "aws-lambda";
import { handler as createOrder } from "../../src/handlers/createOrder";
import { handler as getOrder } from "../../src/handlers/getOrder";
import { handler as worker } from "../../src/handlers/worker";

const sqs = mockClient(SQSClient);
const ddb = mockClient(DynamoDBDocumentClient);
const eb = mockClient(EventBridgeClient);

const http = (p: Partial<APIGatewayProxyEventV2>) =>
  ({ requestContext: { requestId: "req-1" }, ...p }) as APIGatewayProxyEventV2;

const record = (body: object, messageId: string) => ({ messageId, body: JSON.stringify(body), attributes: {} }) as SQSRecord;
const order = (orderId: string, sku = "A1") => ({ orderId, sku, qty: 1, createdAt: "2026-12-19T10:00:00.000Z" });

beforeAll(() => jest.spyOn(console, "log").mockImplementation(() => undefined));
beforeEach(() => {
  sqs.reset(); ddb.reset(); eb.reset();
  process.env.QUEUE_URL = "https://sqs.local/q";
  process.env.TABLE_NAME = "orders";
  process.env.BUS_NAME = "bus";
});

describe("createOrder", () => {
  it("returns 400 and queues nothing for an invalid body", async () => {
    const res = await createOrder(http({ body: '{"sku":"a"}' }));
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body!).errors.length).toBeGreaterThan(0);
    expect(sqs).not.toHaveReceivedCommand(SendMessageCommand);
  });

  it("returns 400 for malformed JSON instead of crashing", async () => {
    expect((await createOrder(http({ body: "{oops" }))).statusCode).toBe(400);
  });

  it("queues a valid order and returns 202 with its id", async () => {
    sqs.on(SendMessageCommand).resolves({ MessageId: "m1" });
    const res = await createOrder(http({ body: JSON.stringify({ sku: "A1", qty: 2 }) }));
    expect(res.statusCode).toBe(202);
    const { orderId } = JSON.parse(res.body!);
    expect(sqs).toHaveReceivedCommandTimes(SendMessageCommand, 1);
    const sent = JSON.parse(sqs.commandCalls(SendMessageCommand)[0].args[0].input.MessageBody!);
    expect(sent).toMatchObject({ orderId, sku: "A1", qty: 2 });
  });

  it("lets an SQS outage surface as an error (API Gateway returns 500)", async () => {
    sqs.on(SendMessageCommand).rejects(new Error("ServiceUnavailable"));
    await expect(createOrder(http({ body: JSON.stringify({ sku: "A1", qty: 1 }) }))).rejects.toThrow();
  });
});

describe("getOrder", () => {
  const id = "3f2b8c1e-9a4d-4e2b-8f1a-0c9d8e7f6a5b";
  it("rejects a non-UUID id without touching the table", async () => {
    expect((await getOrder(http({ pathParameters: { id: "abc" } }))).statusCode).toBe(400);
    expect(ddb).not.toHaveReceivedCommand(GetCommand);
  });
  it("returns 404 when the order is not there yet", async () => {
    ddb.on(GetCommand).resolves({});
    expect((await getOrder(http({ pathParameters: { id } }))).statusCode).toBe(404);
  });
  it("returns the order with orderId instead of the internal key", async () => {
    ddb.on(GetCommand).resolves({ Item: { pk: id, status: "PROCESSED" } });
    const res = await getOrder(http({ pathParameters: { id } }));
    expect(JSON.parse(res.body!)).toEqual({ orderId: id, status: "PROCESSED" });
  });
});

describe("worker", () => {
  it("writes the order and emits OrderProcessed", async () => {
    ddb.on(PutCommand).resolves({});
    eb.on(PutEventsCommand).resolves({ FailedEntryCount: 0 });
    const res = await worker({ Records: [record(order("o1"), "m1")] } as SQSEvent);
    expect(res.batchItemFailures).toEqual([]);
    expect(ddb).toHaveReceivedCommandWith(PutCommand, { ConditionExpression: "attribute_not_exists(pk)" });
    expect(eb).toHaveReceivedCommandTimes(PutEventsCommand, 1);
  });

  it("treats a duplicate message as success and emits no second event", async () => {
    ddb.on(PutCommand).rejects(new ConditionalCheckFailedException({ message: "exists", $metadata: {} }));
    const res = await worker({ Records: [record(order("o1"), "m1")] } as SQSEvent);
    expect(res.batchItemFailures).toEqual([]);
    expect(eb).not.toHaveReceivedCommand(PutEventsCommand);
  });

  it("reports only the failed messages of a batch", async () => {
    ddb.on(PutCommand).resolves({});
    eb.on(PutEventsCommand).resolves({ FailedEntryCount: 0 });
    const res = await worker({
      Records: [record(order("ok1"), "m1"), record(order("bad", "FAIL"), "m2"), record(order("ok2"), "m3")],
    } as SQSEvent);
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: "m2" }]);
    expect(ddb).toHaveReceivedCommandTimes(PutCommand, 2);
  });

  it("fails the message when EventBridge rejects the entry without throwing", async () => {
    ddb.on(PutCommand).resolves({});
    eb.on(PutEventsCommand).resolves({ FailedEntryCount: 1, Entries: [{ ErrorCode: "InternalFailure" }] });
    const res = await worker({ Records: [record(order("o1"), "m1")] } as SQSEvent);
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: "m1" }]);
  });

  it("fails a message with a body that is not JSON", async () => {
    const res = await worker({ Records: [{ messageId: "m1", body: "nope", attributes: {} } as unknown as SQSRecord] } as SQSEvent);
    expect(res.batchItemFailures).toEqual([{ itemIdentifier: "m1" }]);
  });
});
