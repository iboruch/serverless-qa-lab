// Pure business logic: no AWS here, so it is cheap to unit-test.

export type OrderInput = { sku: string; qty: number };
export type Order = OrderInput & { orderId: string; createdAt: string };

export type Validation =
  | { ok: true; value: OrderInput }
  | { ok: false; errors: string[] };

const SKU = /^[A-Z0-9-]{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateOrder(body: unknown): Validation {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, errors: ["body must be a JSON object"] };
  }
  const b = body as Record<string, unknown>;
  const errors: string[] = [];
  if (typeof b.sku !== "string" || !SKU.test(b.sku)) {
    errors.push("sku must be 1-32 characters: A-Z, 0-9 or -");
  }
  if (typeof b.qty !== "number" || !Number.isInteger(b.qty) || b.qty < 1 || b.qty > 100) {
    errors.push("qty must be an integer from 1 to 100");
  }
  return errors.length
    ? { ok: false, errors }
    : { ok: true, value: { sku: b.sku as string, qty: b.qty as number } };
}

/** API Gateway may send the body base64-encoded; bad JSON becomes undefined (a 400, not a 500). */
export function parseBody(raw: string | undefined, isBase64 = false): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(isBase64 ? Buffer.from(raw, "base64").toString("utf8") : raw);
  } catch {
    return undefined;
  }
}

export const isOrderId = (id: unknown): id is string => typeof id === "string" && UUID.test(id);

/** SKU that makes the worker fail on purpose, to exercise retries and the DLQ. */
export const POISON_SKU = "FAIL";
