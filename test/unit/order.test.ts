import { isOrderId, parseBody, validateOrder } from "../../src/domain/order";

describe("validateOrder", () => {
  it.each([
    [{ sku: "A1", qty: 1 }],
    [{ sku: "SKU-123", qty: 100 }],
  ])("accepts %j", (body) => {
    expect(validateOrder(body)).toEqual({ ok: true, value: body });
  });

  it.each([
    [undefined, "body must be a JSON object"],
    [null, "body must be a JSON object"],
    [[1, 2], "body must be a JSON object"],
    [{ sku: "a1", qty: 1 }, "sku"],          // lowercase
    [{ sku: "", qty: 1 }, "sku"],
    [{ sku: "X".repeat(33), qty: 1 }, "sku"], // too long
    [{ sku: "A1", qty: 0 }, "qty"],           // boundary below
    [{ sku: "A1", qty: 101 }, "qty"],         // boundary above
    [{ sku: "A1", qty: 1.5 }, "qty"],
    [{ sku: "A1", qty: "2" }, "qty"],         // wrong type
  ])("rejects %j", (body, field) => {
    const r = validateOrder(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toContain(field);
  });

  it("reports every problem at once", () => {
    const r = validateOrder({});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toHaveLength(2);
  });
});

describe("parseBody", () => {
  it("parses plain and base64 JSON", () => {
    expect(parseBody('{"a":1}')).toEqual({ a: 1 });
    expect(parseBody(Buffer.from('{"a":1}').toString("base64"), true)).toEqual({ a: 1 });
  });
  it("turns bad JSON into undefined instead of throwing", () => {
    expect(parseBody("{nope")).toBeUndefined();
    expect(parseBody(undefined)).toBeUndefined();
  });
});

test("isOrderId", () => {
  expect(isOrderId("3f2b8c1e-9a4d-4e2b-8f1a-0c9d8e7f6a5b")).toBe(true);
  expect(isOrderId("../../etc/passwd")).toBe(false);
  expect(isOrderId(undefined)).toBe(false);
});
