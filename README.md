# serverless-qa-lab

A small AWS serverless app built to practise testing event-driven systems end to end: TypeScript, CDK, Lambda, API Gateway, SQS, DynamoDB and EventBridge, with tests on every layer (Jest, CDK assertions, integration tests on real AWS, a Playwright API suite against an OpenAPI contract, and k6).

Built over a weekend (December 2026) with an AI coding agent (Claude Code), then deployed and tested on a real AWS account.

```
POST /orders ─► API Gateway (HTTP API, throttled 25 rps) ─► Lambda createOrder ─► SQS ─► Lambda worker ─► DynamoDB
                                                                                 │            └─► EventBridge ─► (test rule) ─► SQS EventsTap
                                                                                 └─ after 3 attempts ─► DLQ ─► CloudWatch alarm
GET /orders/{id} ─► API Gateway ─► Lambda getOrder ─► DynamoDB
```

DynamoDB stands in for Aurora PostgreSQL to stay inside the free tier; the testing approach is the same.

## Results on real AWS (eu-central-1, 20 Dec 2026)

| Suite | Result |
|---|---|
| Unit + CDK template tests | 37 passed |
| Integration (deployed stack) | 5 passed: async flow, 400/404, duplicate message → 1 order + 1 event, poison message → DLQ after 3 attempts |
| Playwright API suite vs OpenAPI | 7 passed |
| k6 smoke (1 VU, 30 s) | 544 requests, 0 errors, p95 74 ms, p99 118 ms |
| k6 spike (80 rps vs 25 rps throttle, 40 s) | 2424 requests: 1000 accepted, 1424 throttled with 429, 0 × 5xx; queue and DLQ empty afterwards |
| CloudWatch Logs Insights (worker) | 1549 `order processed`, 3 `order failed` (the poison message's 3 attempts), 1 `duplicate message ignored` |

## Test layers

| Layer | Command | What it checks | Needs AWS |
|---|---|---|---|
| Unit | `npm run test:unit` | validation boundaries, handlers with the AWS SDK mocked, idempotency, partial batch failures, `PutEvents` partial failure | no |
| Infra | `npm run test:infra` | CDK template: DLQ, timeouts < 29 s, visibility timeout ≥ function timeout, throttling, alarm, no wildcard IAM actions, free-tier capacity | no |
| Integration | `npm run test:int` | deployed stack: async flow with polling, 400/404, duplicate delivery, poison message → DLQ | yes |
| API (Playwright) | `npm run test:e2e` | every response validated against `openapi/openapi.json`; fixture creates data; `expect.poll` | yes |
| Performance (k6) | `k6 run -e BASE=<ApiUrl> k6/load.js` | p95/p99 and error-rate thresholds; `-e PROFILE=spike` shows 429s, never 5xx | yes |

## Run it

```bash
npm ci
npm test                  # unit + infra, no AWS needed
npx cdk bootstrap         # once per account/region
npm run deploy            # writes cdk-outputs.json
npm run test:int
npm run test:e2e
k6 run -e BASE=$(node -p 'require("./cdk-outputs.json").OrdersLabStack.ApiUrl') k6/load.js
npm run destroy
```

`.github/workflows/ci.yml` (manual trigger) shows the pipeline shape: fast tests, an ephemeral stack via OIDC (no stored keys), integration and API tests, then an always-run destroy.

## Design notes

- **Idempotent consumer.** SQS standard delivers at least once, so the worker writes with `attribute_not_exists(pk)`; a duplicate is a no-op and emits no second event.
- **Known gap.** If the DynamoDB write succeeds and `PutEvents` fails, the retry sees the item and skips the event. The production fix is an outbox (DynamoDB Streams → EventBridge Pipes).
- **`PutEvents` does not throw on partial failure.** The worker checks `FailedEntryCount` (unit-tested).
- **Partial batch failures.** `ReportBatchItemFailures` returns only the failed messages to the queue.
- **Visibility timeout ≥ function timeout**, otherwise a message is redelivered while still being processed (CDK-tested).
- **API Gateway's 29 s limit.** POST returns 202 and the work happens asynchronously.
- **Async tests poll with a timeout**, never fixed sleeps. Events are observed through a test-only EventBridge rule that copies them to an SQS queue.
- **Throttling.** A k6 spike above 25 rps returns 429, never 5xx.
- **Least privilege** through CDK `grant*` calls; each function can only touch what it uses.
