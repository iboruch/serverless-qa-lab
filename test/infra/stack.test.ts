// CDK assertions: infrastructure rules checked on the synthesized template, no deploy needed.
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { OrdersStack } from "../../lib/orders-stack";

let t: Template;
beforeAll(() => {
  t = Template.fromStack(new OrdersStack(new App(), "Test", { env: { account: "111111111111", region: "eu-central-1" } }));
}, 120_000);

const lambdas = () => Object.values(t.findResources("AWS::Lambda::Function"));
const queues = () => Object.values(t.findResources("AWS::SQS::Queue"));

test("three functions on Node.js 22, all with a timeout below API Gateway's 29 s", () => {
  const fns = lambdas();
  expect(fns).toHaveLength(3);
  for (const f of fns) {
    expect(f.Properties.Runtime).toBe("nodejs22.x");
    expect(f.Properties.Timeout).toBeLessThan(29);
  }
});

test("the work queue sends to a DLQ after 3 receives", () => {
  t.hasResourceProperties("AWS::SQS::Queue", {
    RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
  });
});

test("queue visibility timeout is at least the longest function timeout", () => {
  const maxTimeout = Math.max(...lambdas().map((f) => f.Properties.Timeout ?? 3));
  const work = queues().find((q) => q.Properties?.RedrivePolicy);
  expect(work?.Properties.VisibilityTimeout).toBeGreaterThanOrEqual(maxTimeout);
});

test("the worker reports partial batch failures", () => {
  t.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
    FunctionResponseTypes: ["ReportBatchItemFailures"],
    BatchSize: 10,
  });
});

test("the DLQ has an alarm", () => {
  t.hasResourceProperties("AWS::CloudWatch::Alarm", {
    MetricName: "ApproximateNumberOfMessagesVisible",
    Threshold: 0,
  });
});

test("the API is throttled", () => {
  t.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
    DefaultRouteSettings: Match.objectLike({ ThrottlingRateLimit: 25, ThrottlingBurstLimit: 50 }),
  });
});

test("no IAM statement grants every action", () => {
  for (const p of Object.values(t.findResources("AWS::IAM::Policy"))) {
    for (const s of p.Properties.PolicyDocument.Statement) {
      const actions = [s.Action].flat();
      expect(actions).not.toContain("*");
      expect(actions.some((a: string) => a.endsWith(":*"))).toBe(false);
    }
  }
});

test("the table stays inside DynamoDB's always-free capacity (25 RCU / 25 WCU)", () => {
  t.hasResourceProperties("AWS::DynamoDB::Table", {
    ProvisionedThroughput: { ReadCapacityUnits: 5, WriteCapacityUnits: 10 },
  });
});

test("log groups keep logs for a week", () => {
  t.resourcePropertiesCountIs("AWS::Logs::LogGroup", { RetentionInDays: 7 }, 3);
});
