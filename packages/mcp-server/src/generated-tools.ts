import { readFileSync } from "node:fs";
import { z } from "zod";
import type { WardmoteApiClient } from "./client.js";
import { expandToolsetUnion } from "./config.js";
import { assertKnownArguments, formatErrorResponse, formatTextResponse, renameAliasedArguments } from "./format.js";
import type { ToolDefinition } from "./tools.js";
import type { ToolsetName } from "./tool-overrides.js";

const jsonSchemaValue = z.record(z.string(), z.unknown());

const ARGUMENT_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "POST /api/issues/{id}/children": { parentId: "issueId", parentIssueId: "issueId" },
};

const OPTIONAL_BODY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "POST /api/issues/{id}/children": ["status"],
};

const generatedToolSchema = z.object({
  name: z.string(),
  operationId: z.string(),
  method: z.string(),
  path: z.string(),
  description: z.string(),
  toolset: z.enum(["core", "extended"]),
  authority: z.enum(["agent", "board"]),
  authoritySource: z.enum(["handler", "registry", "probe", "default"]),
  guards: z.array(z.string()),
  permissions: z.array(z.string()),
  boardGuard: z.string().nullable(),
  authorityCapability: z.string().nullable().optional(),
  tags: z.array(z.string()),
  annotations: z.object({
    readOnlyHint: z.boolean(),
    destructiveHint: z.boolean(),
    idempotentHint: z.boolean(),
  }),
  parameters: z.array(
    z.object({
      name: z.string(),
      in: z.enum(["path", "query"]),
      required: z.boolean(),
      schema: jsonSchemaValue,
    }),
  ),
  queryDefaults: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  body: z
    .object({
      required: z.boolean(),
      documented: z.boolean(),
      mode: z.enum(["merge", "nest"]),
      advanced: z.boolean().optional(),
      schema: jsonSchemaValue,
    })
    .optional(),
});

export type GeneratedToolSpec = z.infer<typeof generatedToolSchema>;

let cachedSpecs: GeneratedToolSpec[] | undefined;

const generatedToolListSchema = z.array(generatedToolSchema);

function readGeneratedToolFile(): unknown[] {
  const parsed: unknown = JSON.parse(
    readFileSync(new URL("./generated/api-tools.json", import.meta.url), "utf8"),
  );
  if (!Array.isArray(parsed)) {
    throw new Error("Generated MCP tool definitions must be an array");
  }
  return parsed;
}

export function generatedToolSpecs(): GeneratedToolSpec[] {
  cachedSpecs ??= generatedToolListSchema.parse(readGeneratedToolFile());
  return cachedSpecs;
}

let cachedNotes: string[] | undefined;

export function sharedToolNotes(): string[] {
  cachedNotes ??= z
    .array(z.string())
    .parse(
      JSON.parse(
        readFileSync(new URL("./generated/shared-tool-notes.json", import.meta.url), "utf8"),
      ),
    );
  return cachedNotes;
}

export interface PreparedGeneratedTool {
  spec: GeneratedToolSpec;
  schema: z.ZodObject;
}

const preparedVariants = new Map<string, PreparedGeneratedTool[]>();

export function prepareGeneratedTools(
  toolsets: ReadonlyArray<ToolsetName>,
  management: boolean,
): PreparedGeneratedTool[] {
  const selected = expandToolsetUnion(toolsets);
  const key = `${[...selected].sort().join(",")}|${management ? "management" : "agent"}`;
  const cached = preparedVariants.get(key);
  if (cached) return cached;
  const prepared = generatedToolSpecs()
    .filter((spec) => selected.includes(spec.toolset) && (management || spec.authority === "agent"))
    .map((spec) => ({ spec, schema: inputSchema(spec) }));
  preparedVariants.set(key, prepared);
  return prepared;
}

function inputSchema(spec: GeneratedToolSpec): z.ZodObject {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const parameter of spec.parameters) {
    properties[parameter.name] = parameter.schema;
    if (parameter.required && parameter.name !== "companyId") required.push(parameter.name);
  }
  if (spec.body?.mode === "merge") {
    Object.assign(properties, (spec.body.schema.properties ?? {}) as Record<string, unknown>);
    const optional = OPTIONAL_BODY_FIELDS[spec.operationId] ?? [];
    required.push(...((spec.body.schema.required ?? []) as string[]).filter((name) => !optional.includes(name)));
  } else if (spec.body) {
    properties.body = spec.body.schema;
    if (spec.body.required) required.push("body");
  }
  const schema = {
    type: "object",
    properties,
    ...(required.length > 0 ? { required: [...new Set(required)] } : {}),
  } as z.core.JSONSchema.JSONSchema;
  const converted = z.fromJSONSchema(schema, { defaultTarget: "draft-2020-12" });
  if (!(converted instanceof z.ZodObject)) {
    throw new Error(`Generated tool ${spec.name} did not produce an object schema`);
  }
  if (!spec.body?.advanced) return converted;
  return converted.extend({
    advanced: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        `any other field accepted by ${spec.method} ${spec.path}; see wardmoteApiRequest for the full schema`,
      ),
  });
}

function requestPath(client: WardmoteApiClient, spec: GeneratedToolSpec, values: Record<string, unknown>) {
  let path = spec.path;
  const query = new URLSearchParams();
  for (const parameter of spec.parameters) {
    const supplied = values[parameter.name];
    delete values[parameter.name];
    if (parameter.in === "path") {
      const resolved =
        parameter.name === "companyId"
          ? client.resolveCompanyId(typeof supplied === "string" ? supplied : null)
          : supplied;
      if (resolved === undefined || resolved === null || resolved === "") {
        throw new Error(`${parameter.name} is required by ${spec.operationId}`);
      }
      path = path.replace(`{${parameter.name}}`, encodeURIComponent(String(resolved)));
      continue;
    }
    const effective = supplied ?? spec.queryDefaults?.[parameter.name];
    if (effective === undefined || effective === null) continue;
    for (const entry of Array.isArray(effective) ? effective : [effective]) {
      query.append(parameter.name, String(entry));
    }
  }
  const search = query.toString();
  return search.length > 0 ? `${path}?${search}` : path;
}

export function bindGeneratedTools(
  prepared: ReadonlyArray<PreparedGeneratedTool>,
  client: WardmoteApiClient,
): ToolDefinition[] {
  return prepared.map(({ spec, schema }) => ({
    name: spec.name,
    description: spec.description,
    schema,
    annotations: {
      readOnlyHint: spec.annotations.readOnlyHint,
      destructiveHint: spec.annotations.destructiveHint,
      idempotentHint: spec.annotations.idempotentHint,
    },
    execute: async (rawInput: Record<string, unknown>) => {
      try {
        const input = renameAliasedArguments(rawInput, ARGUMENT_ALIASES[spec.operationId] ?? {});
        assertKnownArguments(input, Object.keys(schema.shape));
        const values: Record<string, unknown> = { ...schema.parse(input) };
        const advanced = values.advanced as Record<string, unknown> | undefined;
        delete values.advanced;
        const path = requestPath(client, spec, values);
        const requestBody =
          spec.body?.mode === "nest"
            ? values.body
            : spec.body
              ? values
              : spec.method === "GET"
                ? undefined
                : {};
        const body =
          advanced && requestBody !== undefined && requestBody !== null
            ? { ...(requestBody as Record<string, unknown>), ...advanced }
            : requestBody;
        return formatTextResponse(
          await client.requestJson(spec.method, path, body === undefined ? {} : { body }),
        );
      } catch (error) {
        return formatErrorResponse(error);
      }
    },
  }));
}

export function createGeneratedToolDefinitions(
  client: WardmoteApiClient,
  toolsets: ReadonlyArray<ToolsetName>,
  management = false,
): ToolDefinition[] {
  return bindGeneratedTools(prepareGeneratedTools(toolsets, management), client);
}
