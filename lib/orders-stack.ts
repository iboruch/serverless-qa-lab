import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import * as path from "node:path";

/**
 * POST /orders -> createOrder Lambda -> SQS -> worker Lambda -> DynamoDB + EventBridge
 * GET /orders/{id} -> getOrder Lambda -> DynamoDB
 * A test-only rule copies every lab.orders event into the EventsTap queue so tests can see events.
 */
export class OrdersStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const table = new dynamodb.Table(this, "Orders", {
      partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
      // Fixed provisioned capacity stays inside DynamoDB's always-free 25 RCU / 25 WCU.
      billingMode: dynamodb.BillingMode.PROVISIONED,
      readCapacity: 5,
      writeCapacity: 10,
      removalPolicy: RemovalPolicy.DESTROY, // lab only: cdk destroy removes the data
    });

    const dlq = new sqs.Queue(this, "OrdersDlq", { retentionPeriod: Duration.days(4) });
    // Visibility timeout must be >= the worker timeout, or a message is redelivered while still being processed.
    const queue = new sqs.Queue(this, "OrdersQueue", {
      visibilityTimeout: Duration.seconds(10),
      deadLetterQueue: { queue: dlq, maxReceiveCount: 3 },
    });

    const bus = new events.EventBus(this, "Bus");
    const tap = new sqs.Queue(this, "EventsTap", { retentionPeriod: Duration.hours(1) });
    new events.Rule(this, "TapRule", {
      eventBus: bus,
      eventPattern: { source: ["lab.orders"] },
      targets: [new targets.SqsQueue(tap)],
    });

    const fn = (name: string, file: string, environment: Record<string, string>) =>
      new NodejsFunction(this, name, {
        entry: path.join(__dirname, "../src/handlers", file),
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 256,
        timeout: Duration.seconds(5),
        environment,
        bundling: { minify: true, sourceMap: true },
        logGroup: new logs.LogGroup(this, `${name}Logs`, {
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      });

    const createOrder = fn("CreateOrder", "createOrder.ts", { QUEUE_URL: queue.queueUrl });
    const getOrder = fn("GetOrder", "getOrder.ts", { TABLE_NAME: table.tableName });
    const worker = fn("Worker", "worker.ts", { TABLE_NAME: table.tableName, BUS_NAME: bus.eventBusName });

    // Least privilege through grants: each function gets only what it uses.
    queue.grantSendMessages(createOrder);
    table.grantReadData(getOrder);
    table.grantWriteData(worker);
    bus.grantPutEventsTo(worker);

    worker.addEventSource(
      new SqsEventSource(queue, {
        batchSize: 10,
        maxBatchingWindow: Duration.seconds(1),
        reportBatchItemFailures: true,
      }),
    );

    const api = new apigwv2.HttpApi(this, "Api", { description: "serverless-qa-lab orders API" });
    api.addRoutes({ path: "/orders", methods: [apigwv2.HttpMethod.POST],
                    integration: new HttpLambdaIntegration("CreateOrderInt", createOrder) });
    api.addRoutes({ path: "/orders/{id}", methods: [apigwv2.HttpMethod.GET],
                    integration: new HttpLambdaIntegration("GetOrderInt", getOrder) });

    // Low throttling on purpose, so a k6 spike shows 429s.
    const stage = api.defaultStage!.node.defaultChild as apigwv2.CfnStage;
    stage.defaultRouteSettings = { throttlingRateLimit: 25, throttlingBurstLimit: 50 };

    new cloudwatch.Alarm(this, "DlqNotEmpty", {
      alarmDescription: "Messages are failing and landing in the DLQ",
      metric: dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(1) }),
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new CfnOutput(this, "ApiUrl", { value: api.apiEndpoint });
    new CfnOutput(this, "TableName", { value: table.tableName });
    new CfnOutput(this, "QueueUrl", { value: queue.queueUrl });
    new CfnOutput(this, "DlqUrl", { value: dlq.queueUrl });
    new CfnOutput(this, "TapQueueUrl", { value: tap.queueUrl });
    new CfnOutput(this, "BusName", { value: bus.eventBusName });
  }
}
