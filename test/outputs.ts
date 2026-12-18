// Reads the stack outputs written by `npm run deploy` (cdk deploy --outputs-file cdk-outputs.json).
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";

export type Outputs = {
  ApiUrl: string; TableName: string; QueueUrl: string; DlqUrl: string; TapQueueUrl: string; BusName: string;
};

export function stackOutputs(): Outputs {
  const file = path.join(__dirname, "..", "cdk-outputs.json");
  if (!existsSync(file)) throw new Error("cdk-outputs.json not found: run `npm run deploy` first");
  return JSON.parse(readFileSync(file, "utf8")).OrdersLabStack;
}

/** Poll instead of sleeping: return as soon as fn gives a value, fail after timeoutMs. */
export async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 30_000, everyMs = 1_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  throw new Error(`Condition not met within ${timeoutMs} ms`);
}
