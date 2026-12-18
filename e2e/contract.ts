// Validates a response body against the schema the OpenAPI spec declares for that path, method and status.
import Ajv from "ajv";
import addFormats from "ajv-formats";
import spec from "../openapi/openapi.json";

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
ajv.addSchema({ components: spec.components }, "spec");

export function contractErrors(path: string, method: "get" | "post", status: number, body: unknown): string[] {
  const op = (spec.paths as any)[path]?.[method];
  const content = op?.responses?.[String(status)]?.content;
  if (!op?.responses?.[String(status)]) return [`status ${status} is not documented for ${method.toUpperCase()} ${path}`];
  if (!content) return [];
  const ref: string = content["application/json"].schema.$ref; // e.g. #/components/schemas/Order
  const validate = ajv.getSchema(`spec${ref}`)!;
  return validate(body) ? [] : (validate.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message}`);
}
