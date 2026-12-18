// Playwright API suite: every response is checked against openapi/openapi.json.
import { expect, test as base } from "@playwright/test";
import { contractErrors } from "./contract";

type Fx = { createdOrderId: string };

// Fixture: creates an order through the API before the test that needs it.
const test = base.extend<Fx>({
  createdOrderId: async ({ request }, use) => {
    const res = await request.post("/orders", { data: { sku: "PW-1", qty: 2 } });
    expect(res.status()).toBe(202);
    await use((await res.json()).orderId);
  },
});

test("POST /orders returns 202 matching the contract", async ({ request }) => {
  const res = await request.post("/orders", { data: { sku: "PW-2", qty: 1 } });
  expect(res.status()).toBe(202);
  expect(contractErrors("/orders", "post", 202, await res.json())).toEqual([]);
});

for (const [name, data] of [
  ["missing fields", {}],
  ["lowercase sku", { sku: "abc", qty: 1 }],
  ["qty above max", { sku: "A1", qty: 101 }],
  ["qty as string", { sku: "A1", qty: "1" }],
] as const) {
  test(`POST /orders rejects ${name} with a documented 400`, async ({ request }) => {
    const res = await request.post("/orders", { data });
    expect(res.status()).toBe(400);
    expect(contractErrors("/orders", "post", 400, await res.json())).toEqual([]);
  });
}

test("GET /orders/{id} becomes 200 once the worker is done", async ({ request, createdOrderId }) => {
  // Web-first style polling instead of a fixed sleep.
  await expect
    .poll(async () => (await request.get(`/orders/${createdOrderId}`)).status(), { timeout: 30_000 })
    .toBe(200);
  const res = await request.get(`/orders/${createdOrderId}`);
  const body = await res.json();
  expect(contractErrors("/orders/{id}", "get", 200, body)).toEqual([]);
  expect(body).toMatchObject({ orderId: createdOrderId, sku: "PW-1", qty: 2, status: "PROCESSED" });
});

test("GET /orders/{id} with a malformed id is a documented 400", async ({ request }) => {
  const res = await request.get("/orders/123");
  expect(res.status()).toBe(400);
  expect(contractErrors("/orders/{id}", "get", 400, await res.json())).toEqual([]);
});
