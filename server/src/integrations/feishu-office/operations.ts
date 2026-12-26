import { z } from "zod";
import { FeishuOfficeError, OFFICE_SCOPES, type Data, type Method, type Principal } from "./cli";

export { OFFICE_SCOPES };

export const officeId = "builtin~feishu-office";
export const officePrefix = "mcp:" + officeId + ":tool:";
export const officeMethod = {
  feishu_base_tables: "base.table-list",
  feishu_base_fields: "base.field-list",
  feishu_base_records_query: "base.record-list",
  feishu_base_record_get: "base.record-get",
  feishu_base_record_update: "base.record-update",
  feishu_doc_get: "docs.fetch",
  feishu_doc_update: "docs.update",
} as const satisfies Record<string, Method>;
export type Operation = keyof typeof officeMethod;
export const operations = Object.keys(officeMethod) as Operation[];

export const toolScopes: Record<Operation, readonly string[]> = {
  feishu_base_tables: ["base:table:read"],
  feishu_base_fields: ["base:field:read"],
  feishu_base_records_query: ["base:record:read"],
  feishu_base_record_get: ["base:record:read"],
  feishu_base_record_update: ["base:record:update", "base:record:read"],
  feishu_doc_get: ["docx:document:readonly"],
  feishu_doc_update: ["docx:document:write_only", "docx:document:readonly"],
};

const token = z.string().regex(/^[A-Za-z0-9]{6,64}$/);
const tableIdSchema = z.string().regex(/^tbl[A-Za-z0-9]{1,32}$/);
const recordIdSchema = z.string().regex(/^rec[A-Za-z0-9]{1,40}$/);
const fieldIdSchema = z.string().regex(/^fld[A-Za-z0-9]{1,40}$/);
const blockIdSchema = z.string().regex(/^[A-Za-z0-9]{1,64}$/);
const fieldRef = z.string().min(1).max(128).refine(s => !/^[-@]/.test(s) && !/[\x00-\x1f\x7f]/.test(s));
const idRef = z.object({ id: z.string().regex(/^[A-Za-z0-9_]{1,64}$/) }).strict();

const filterScalar = z.union([
  z.string().max(500).refine(s => !s.includes("\x00")),
  z.number().finite(),
  z.boolean(),
  idRef,
]);
const filterValue = z.union([
  filterScalar,
  z.array(z.union([z.string().max(500), z.number().finite(), idRef])).min(1).max(50),
]);
const condition = z.union([
  z.tuple([fieldRef, z.literal("=="), filterValue]),
  z.tuple([fieldRef, z.literal("!="), filterValue]),
  z.tuple([fieldRef, z.literal(">"), filterValue]),
  z.tuple([fieldRef, z.literal(">="), filterValue]),
  z.tuple([fieldRef, z.literal("<"), filterValue]),
  z.tuple([fieldRef, z.literal("<="), filterValue]),
  z.tuple([fieldRef, z.literal("intersects"), filterValue]),
  z.tuple([fieldRef, z.literal("disjoint"), filterValue]),
  z.tuple([fieldRef, z.literal("empty")]),
  z.tuple([fieldRef, z.literal("non_empty")]),
]);
const filterSchema = z.object({
  logic: z.enum(["and", "or"]).optional(),
  conditions: z.array(condition).min(1).max(20),
}).strict();
const sortSchema = z.array(z.object({ field: fieldRef, desc: z.boolean().optional() }).strict()).min(1).max(10);

const cellText = z.string().max(8000).refine(s => !s.includes("\x00"));
const cellValue = z.union([
  z.null(),
  z.boolean(),
  z.number().finite(),
  cellText,
  z.array(z.union([cellText, z.number().finite(), idRef])).max(50),
  z.object({ lng: z.number().finite(), lat: z.number().finite() }).strict(),
]);
const fieldsSchema = z.record(fieldIdSchema, cellValue).superRefine((value, ctx) => {
  const keys = Object.keys(value);
  if (keys.length < 1 || keys.length > 30) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "fields count 1..30" });
  if (JSON.stringify(value).length > 16_000) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "fields too large" });
});

const safeMarkdown = (s: string) => {
  const lower = s.toLowerCase();
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(s)) return false;
  return !["<img", "<source", "<whiteboard", "<html5-block", "!["].some(marker => lower.includes(marker));
};
const docContent = z.string().max(20_000).refine(safeMarkdown);
const docPattern = z.string().min(1).max(2000).refine(safeMarkdown);
const commandSchema = z.enum(["str_replace", "append", "block_insert_after", "block_replace"]);
const docUpdateBase = z.object({
  doc: z.string().min(1).max(2048),
  command: commandSchema,
  revisionId: z.number().int().min(1),
  content: docContent.optional(),
  pattern: docPattern.optional(),
  blockId: blockIdSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.command === "str_replace") {
    if (!value.pattern) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "pattern required" });
    if (value.blockId !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "blockId not allowed" });
  } else {
    if (value.pattern !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "pattern not allowed" });
    if (value.content === undefined || value.content.length < 1) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "content required" });
    if (value.command === "append" && value.blockId !== undefined)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "blockId not allowed" });
    if (value.command !== "append" && !value.blockId)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "blockId required" });
  }
});

const baseSchema = z.string().min(1).max(2048);
const offsetSchema = z.number().int().min(0).max(1_000_000).default(0);
const tableLimit = z.number().int().min(1).max(300).default(50);
const recordLimit = z.number().int().min(1).max(100).default(20);
const fieldIdsSchema = z.array(fieldIdSchema).min(1).max(50);

export function parseBaseRef(raw: string): string {
  if (token.safeParse(raw).success) return raw;
  let url: URL;
  try { url = new URL(raw); } catch { throw new FeishuOfficeError("invalid"); }
  if (!isOfficeWebHost(url)) throw new FeishuOfficeError("invalid");
  const match = /^\/base\/([A-Za-z0-9]{6,64})\/?$/.exec(url.pathname);
  if (!match) throw new FeishuOfficeError("invalid");
  return match[1]!;
}

export function parseDocRef(raw: string): { token: string; docKind: "docx" | "wiki" } {
  if (token.safeParse(raw).success) return { token: raw, docKind: "docx" };
  let url: URL;
  try { url = new URL(raw); } catch { throw new FeishuOfficeError("invalid"); }
  if (!isOfficeWebHost(url)) throw new FeishuOfficeError("invalid");
  const match = /^\/(docx|wiki)\/([A-Za-z0-9]{6,64})\/?$/.exec(url.pathname);
  if (!match) throw new FeishuOfficeError("invalid");
  return { token: match[2]!, docKind: match[1] as "docx" | "wiki" };
}

function isOfficeWebHost(url: URL) {
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return ["feishu.cn", "larksuite.com", "larkoffice.com"].some(domain => host === domain || host.endsWith("." + domain));
}

export function officeLink(who: { domain: "feishu" | "lark" }, kind: "base" | "docx" | "wiki", refToken: string, tableId?: string) {
  const origin = who.domain === "lark" ? "https://www.larksuite.com" : "https://www.feishu.cn";
  if (kind === "base") return origin + "/base/" + refToken + (tableId ? "?table=" + encodeURIComponent(tableId) : "");
  return origin + "/" + kind + "/" + refToken;
}

export function requestFor(tool: Operation, args: Data): Data {
  const parse = <S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> => {
    const result = schema.safeParse(value);
    if (!result.success) throw new FeishuOfficeError("invalid");
    return result.data;
  };
  switch (tool) {
    case "feishu_base_tables": {
      const input = parse(z.object({ base: baseSchema, offset: offsetSchema, limit: tableLimit }).strict(), args);
      return { baseToken: parseBaseRef(input.base), offset: input.offset, limit: input.limit };
    }
    case "feishu_base_fields": {
      const input = parse(z.object({ base: baseSchema, tableId: tableIdSchema, offset: offsetSchema, limit: tableLimit }).strict(), args);
      return { baseToken: parseBaseRef(input.base), tableId: input.tableId, offset: input.offset, limit: input.limit };
    }
    case "feishu_base_records_query": {
      const input = parse(z.object({
        base: baseSchema, tableId: tableIdSchema,
        fieldIds: fieldIdsSchema.optional(), filter: filterSchema.optional(), sort: sortSchema.optional(),
        offset: offsetSchema, limit: recordLimit,
      }).strict(), args);
      const filterJson = input.filter ? JSON.stringify(input.filter) : undefined;
      const sortJson = input.sort ? JSON.stringify(input.sort) : undefined;
      if (filterJson && filterJson.length > 8192) throw new FeishuOfficeError("invalid");
      if (sortJson && sortJson.length > 2048) throw new FeishuOfficeError("invalid");
      return {
        baseToken: parseBaseRef(input.base), tableId: input.tableId,
        ...(input.fieldIds?.length ? { fieldIds: [...input.fieldIds] } : {}),
        ...(filterJson ? { filterJson } : {}), ...(sortJson ? { sortJson } : {}),
        offset: input.offset, limit: input.limit,
      };
    }
    case "feishu_base_record_get": {
      const input = parse(z.object({
        base: baseSchema, tableId: tableIdSchema, recordId: recordIdSchema, fieldIds: fieldIdsSchema.optional(),
      }).strict(), args);
      return {
        baseToken: parseBaseRef(input.base), tableId: input.tableId, recordId: input.recordId,
        ...(input.fieldIds?.length ? { fieldIds: [...input.fieldIds] } : {}),
      };
    }
    case "feishu_base_record_update": {
      const input = parse(z.object({
        base: baseSchema, tableId: tableIdSchema, recordId: recordIdSchema, fields: fieldsSchema,
      }).strict(), args);
      return {
        baseToken: parseBaseRef(input.base), tableId: input.tableId, recordId: input.recordId,
        fields: Object.fromEntries(Object.entries(input.fields).sort(([a], [b]) => a.localeCompare(b))),
      };
    }
    case "feishu_doc_get": {
      const input = parse(z.object({
        doc: z.string().min(1).max(2048), detail: z.enum(["simple", "with-ids"]).default("simple"),
      }).strict(), args);
      const ref = parseDocRef(input.doc);
      return { docToken: ref.token, docKind: ref.docKind, detail: input.detail };
    }
    case "feishu_doc_update": {
      const input = parse(docUpdateBase, args);
      const ref = parseDocRef(input.doc);
      return {
        docToken: ref.token, docKind: ref.docKind, command: input.command, revisionId: input.revisionId,
        ...(input.command === "str_replace"
          ? { pattern: input.pattern!, content: input.content ?? "" }
          : { content: input.content! }),
        ...(input.blockId ? { blockId: input.blockId } : {}),
      };
    }
  }
}

const CELL_TEXT_MAX = 2_000;
const MAX_COLUMNS = 50;
const MAX_MATRIX_JSON = 120_000;
const MAX_DOC_CONTENT = 60_000;

function sanitizeCell(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || typeof value === "boolean") return value ?? null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value.slice(0, CELL_TEXT_MAX);
  if (depth >= 5) return null;
  if (Array.isArray(value)) return value.slice(0, 50).map(v => sanitizeCell(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 50)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      out[k] = sanitizeCell(v, depth + 1);
    }
    return out;
  }
  return null;
}

const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

type Column = { fieldId: string; name: string; type?: string };
function matrixColumns(raw: Data) {
  const names = asArray(raw.fields);
  const ids = asArray(raw.field_id_list);
  const types = asArray(raw.field_type_list);
  const columns: Column[] = [];
  const indexes: number[] = [];
  const used = new Set<string>();
  for (let i = 0; i < names.length && columns.length < MAX_COLUMNS; i++) {
    const name = typeof names[i] === "string" ? names[i] as string : "";
    if (!name || name === "record_id") continue;
    const rawId = typeof ids[i] === "string" && ids[i] ? ids[i] as string : name;
    if (used.has(rawId)) continue;
    used.add(rawId);
    const fieldType = typeof types[i] === "string" ? types[i] as string : undefined;
    columns.push({ fieldId: rawId, name, ...(fieldType ? { type: fieldType } : {}) });
    indexes.push(i);
  }
  return { columns, indexes };
}

function rowValues(columns: Column[], indexes: number[], row: unknown[]) {
  const values: Record<string, unknown> = {};
  columns.forEach((column, position) => {
    const cell = row[indexes[position]];
    if (cell !== undefined) values[column.fieldId] = sanitizeCell(cell);
  });
  return values;
}

function matrixRecord(raw: Data, recordId: string, columns?: Column[], indexes?: number[]) {
  const { columns: cols, indexes: idx } = columns && indexes ? { columns, indexes } : matrixColumns(raw);
  const ids = asArray(raw.record_id_list);
  const rows = asArray(raw.data);
  const at = ids.findIndex(id => id === recordId);
  if (at < 0 || !Array.isArray(rows[at])) return undefined;
  return { recordId, values: rowValues(cols, idx, rows[at] as unknown[]) };
}

export function resultFor(tool: Operation, raw: Data, body: Data, who: Principal): Data {
  const domain = who.domain;
  switch (tool) {
    case "feishu_base_tables": {
      const offset = typeof body.offset === "number" ? body.offset : 0;
      const tables = asArray(raw.tables).slice(0, 300).map(item => {
        const record = asRecord(item);
        const id = record.id ?? record.table_id;
        const name = record.name ?? record.table_name;
        return {
          tableId: typeof id === "string" ? id : "",
          name: typeof name === "string" ? name.slice(0, 200) : "",
        };
      }).filter(t => t.tableId);
      const total = typeof raw.total === "number" && Number.isFinite(raw.total) ? raw.total : tables.length;
      const hasMore = typeof raw.has_more === "boolean" ? raw.has_more : offset + tables.length < total;
      return { tables, total, offset, hasMore, ...(hasMore ? { nextOffset: offset + tables.length } : {}),
        link: officeLink({ domain }, "base", String(body.baseToken)) };
    }
    case "feishu_base_fields": {
      const offset = typeof body.offset === "number" ? body.offset : 0;
      const fields = asArray(raw.fields).slice(0, 300).map(item => {
        const record = asRecord(item);
        const id = record.id ?? record.field_id;
        const name = record.name ?? record.field_name;
        const type = record.type ?? record.ui_type ?? record.field_type;
        return {
          fieldId: typeof id === "string" ? id : "",
          name: typeof name === "string" ? name.slice(0, 200) : "",
          ...(typeof type === "string" || typeof type === "number" ? { type } : {}),
        };
      }).filter(f => f.fieldId);
      const total = typeof raw.total === "number" && Number.isFinite(raw.total) ? raw.total : fields.length;
      const hasMore = typeof raw.has_more === "boolean" ? raw.has_more : offset + fields.length < total;
      return { fields, total, offset, hasMore, ...(hasMore ? { nextOffset: offset + fields.length } : {}),
        link: officeLink({ domain }, "base", String(body.baseToken), String(body.tableId)) };
    }
    case "feishu_base_records_query": {
      const offset = typeof body.offset === "number" ? body.offset : 0;
      const { columns, indexes } = matrixColumns(raw);
      const ids = asArray(raw.record_id_list);
      const rows = asArray(raw.data);
      const records: { recordId: string; values: Record<string, unknown> }[] = [];
      // Reserve space for pagination and the link. Bound each page in one
      // pass, advancing past an oversized record without inventing values.
      let remaining = MAX_MATRIX_JSON - JSON.stringify(columns).length - 1024;
      let truncated = false;
      for (let i = 0; i < rows.length; i++) {
        const recordId = typeof ids[i] === "string" ? ids[i] as string : "";
        if (!recordId || !Array.isArray(rows[i])) continue;
        const item = { recordId, values: rowValues(columns, indexes, rows[i] as unknown[]) };
        const size = JSON.stringify(item).length + 1;
        if (size > remaining) {
          truncated = true;
          if (!records.length) records.push({ recordId, values: {} });
          break;
        }
        remaining -= size;
        records.push(item);
      }
      const total = typeof raw.total === "number" && Number.isFinite(raw.total) ? raw.total : undefined;
      const hasMore = records.length > 0 && (rows.length > records.length ||
        (typeof raw.has_more === "boolean" ? raw.has_more : total !== undefined && offset + records.length < total));
      const result: Data = {
        tableId: String(body.tableId), columns, records, hasMore,
        ...(total !== undefined ? { total } : {}),
        link: officeLink({ domain }, "base", String(body.baseToken), String(body.tableId)),
      };
      if (truncated) result.truncated = true;
      if (hasMore) result.nextOffset = offset + records.length;
      return result;
    }
    case "feishu_base_record_get": {
      const { columns, indexes } = matrixColumns(raw);
      const found = matrixRecord(raw, String(body.recordId), columns, indexes);
      const records = found ? [found] : [];
      const result: Data = {
        tableId: String(body.tableId), recordId: String(body.recordId), columns, records, notFound: !found,
        link: officeLink({ domain }, "base", String(body.baseToken), String(body.tableId)),
      };
      if (JSON.stringify(result).length > MAX_MATRIX_JSON) {
        result.truncated = true;
        for (const item of records) item.values = {};
      }
      return result;
    }
    case "feishu_base_record_update":
      return { tableId: String(body.tableId), recordId: String(body.recordId),
        link: officeLink({ domain }, "base", String(body.baseToken), String(body.tableId)) };
    case "feishu_doc_get": {
      const doc = asRecord(raw.document);
      const content = typeof doc.content === "string" ? doc.content : "";
      const docKind = body.docKind === "wiki" ? "wiki" : "docx";
      const documentId = typeof doc.document_id === "string" && doc.document_id ? doc.document_id : String(body.docToken);
      return {
        documentId,
        ...(typeof doc.revision_id === "number" ? { revisionId: doc.revision_id } : {}),
        content: content.slice(0, MAX_DOC_CONTENT), truncated: content.length > MAX_DOC_CONTENT,
        link: officeLink({ domain }, docKind, docKind === "wiki" ? String(body.docToken) : documentId),
      };
    }
    case "feishu_doc_update":
      return { documentId: String(body.docToken),
        link: officeLink({ domain }, body.docKind === "wiki" ? "wiki" : "docx", String(body.docToken)) };
  }
}

function textOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && !Array.isArray(value) &&
      typeof (value as Record<string, unknown>).text === "string") {
    return String((value as Record<string, unknown>).text);
  }
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(v => v && typeof v === "object" && typeof (v as Record<string, unknown>).text === "string")) {
      return (value as Record<string, unknown>[]).map(v => String(v.text)).join("");
    }
    if (value.length === 1) return textOf(value[0]);
  }
  return undefined;
}

export function valueMatches(expected: unknown, actual: unknown): boolean {
  if (expected === null) return actual === null || actual === undefined || actual === "" || (Array.isArray(actual) && actual.length === 0);
  if (typeof expected === "boolean") return actual === expected;
  if (typeof expected === "number") return typeof actual === "number" && Math.abs(expected - actual) < 1e-6;
  if (typeof expected === "string") return textOf(actual) === expected;
  if (Array.isArray(expected)) {
    if (expected.every(v => typeof v === "string")) {
      const actualTexts = Array.isArray(actual) && actual.every(v => typeof v === "string")
        ? actual as string[]
        : undefined;
      if (expected.length === 1 && typeof actual === "string") return actual === expected[0];
      if (!actualTexts || actualTexts.length !== expected.length) return false;
      const left = new Set(expected), right = new Set(actualTexts);
      return left.size === right.size && [...left].every(v => right.has(v));
    }
    if (expected.every(v => v && typeof v === "object" && "id" in (v as Record<string, unknown>))) {
      if (!Array.isArray(actual) || actual.length !== expected.length) return false;
      const idOf = (v: unknown) => typeof v === "string" ? v
        : v && typeof v === "object" && typeof (v as Record<string, unknown>).id === "string"
          ? (v as Record<string, unknown>).id as string : undefined;
      const expectedIds = new Set(expected.map(idOf));
      const actualIds = new Set(actual.map(idOf));
      return !expectedIds.has(undefined) && !actualIds.has(undefined) && expectedIds.size === actualIds.size &&
        [...expectedIds].every(id => actualIds.has(id));
    }
    return false;
  }
  if (expected && typeof expected === "object" && "lng" in expected && "lat" in expected) {
    if (!actual || typeof actual !== "object") return false;
    const e = expected as { lng: unknown; lat: unknown }, a = actual as { lng?: unknown; lat?: unknown };
    return typeof a.lng === "number" && typeof a.lat === "number" &&
      typeof e.lng === "number" && typeof e.lat === "number" &&
      Math.abs(a.lng - e.lng) < 1e-6 && Math.abs(a.lat - e.lat) < 1e-6;
  }
  return false;
}

export function matchRecord(values: Record<string, unknown> | undefined, expected: Record<string, unknown>) {
  const mismatchedFields = Object.keys(expected).filter(key => !values || !Object.hasOwn(values, key) || !valueMatches(expected[key], values[key]));
  return { matched: mismatchedFields.length === 0, mismatchedFields };
}

// Confirmation uses the official write receipt when there is one; otherwise it
// checks the pre-write/post-write content against the requested operation.
// Anything that cannot be confirmed stays "unknown" (never auto-resend).
export function matchDoc(body: Data, fullContent: string, before?: string, receipt?: Data): boolean {
  if (typeof fullContent !== "string") return false;
  if (receipt) {
    const result = typeof receipt.result === "string" ? receipt.result.trim().toLowerCase() : "";
    const updated = typeof receipt.updated_blocks_count === "number" ? receipt.updated_blocks_count : undefined;
    if (result && result !== "success") return false;
    if (updated === 0) return false;
    return true;
  }
  if (before === undefined) return false;
  const content = typeof body.content === "string" ? body.content : "";
  const pattern = typeof body.pattern === "string" ? body.pattern : "";
  const replace = body.command === "str_replace" ||
    (body.command === undefined && typeof body.pattern === "string");
  if (replace) {
    if (!pattern || fullContent === before) return false;
    // The official str_replace replaces the matched text; accept either the
    // first-occurrence or all-occurrences result, nothing else.
    return fullContent === before.replace(pattern, content) ||
      fullContent === before.replaceAll(pattern, content);
  }
  if (body.command === "append" || body.command === undefined) {
    if (!content) return false;
    const prefix = before.trimEnd();
    return fullContent.startsWith(prefix) && fullContent.slice(prefix.length).includes(content);
  }
  // block_replace / block_insert_after: new text appears and the document changed.
  return !!content && fullContent !== before && fullContent.includes(content) && !before.includes(content);
}

export function matchWrite(tool: Operation, body: Data, readRaw: Data, beforeRaw?: Data, receipt?: Data): { verified: boolean; mismatchedFields?: string[] } {
  if (tool === "feishu_base_record_update") {
    const { columns, indexes } = matrixColumns(readRaw);
    const found = matrixRecord(readRaw, String(body.recordId), columns, indexes);
    const result = matchRecord(found?.values, asRecord(body.fields));
    return { verified: result.matched, ...(result.mismatchedFields.length ? { mismatchedFields: result.mismatchedFields } : {}) };
  }
  if (tool === "feishu_doc_update") {
    const doc = asRecord(readRaw.document);
    const beforeDoc = beforeRaw ? asRecord(beforeRaw.document) : undefined;
    const before = typeof beforeDoc?.content === "string" ? beforeDoc.content : undefined;
    // A matching phrase on the original revision (or a missing response for
    // a deletion) cannot confirm a write.
    return { verified: typeof doc.document_id === "string" && !!doc.document_id &&
      (body.docKind === "wiki" || doc.document_id === body.docToken) &&
      typeof doc.revision_id === "number" && Number.isSafeInteger(doc.revision_id) &&
      doc.revision_id > Number(body.revisionId) && typeof doc.content === "string" &&
      matchDoc(body, doc.content, before, receipt) };
  }
  return { verified: false };
}

export function discover(scopes: ReadonlySet<string>): Set<Operation> {
  const allowed = new Set<Operation>();
  for (const tool of operations) {
    if (toolScopes[tool].every(scope => scopes.has(scope))) allowed.add(tool);
  }
  return allowed;
}

export function approvalSummary(tool: string, input: Data): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(officeMethod, tool)) return undefined;
  try {
    const body = requestFor(tool as Operation, input);
    switch (tool) {
      case "feishu_base_tables": return "飞书列出数据表 · " + String(body.baseToken).slice(0, 24);
      case "feishu_base_fields": return "飞书列出字段 · " + String(body.tableId);
      case "feishu_base_records_query": return "飞书按条件查询记录 · " + String(body.tableId) + (body.filterJson ? " · 含筛选" : "");
      case "feishu_base_record_get": return "飞书回查记录 · " + String(body.recordId);
      case "feishu_base_record_update": {
        const count = Object.keys(asRecord(body.fields)).length;
        return "飞书更新既有记录字段 · " + String(body.recordId) + " · " + count + "项";
      }
      case "feishu_doc_get": return "飞书读取文档 · " + String(body.docToken).slice(0, 32);
      case "feishu_doc_update": {
        const label: Record<string, string> = {
          str_replace: "替换文本", append: "末尾追加", block_insert_after: "块后插入", block_replace: "替换块",
        };
        return "飞书修改文档（" + (label[String(body.command)] ?? "修改") + "） · " + String(body.docToken).slice(0, 20);
      }
      default: return;
    }
  } catch { return; }
}

const prop = (description: string, extra: Data = {}) => ({ type: "string", description, ...extra });
const intProp = (description: string, minimum: number, maximum: number, defaultValue: number) =>
  ({ type: "integer", description, minimum, maximum, default: defaultValue });
const baseProp = prop("Base token or https://...feishu.cn/base/<token> URL (wiki Base URLs are not supported).");
const tableProp = prop("Table ID starting with tbl (use feishu_base_tables to discover).", { pattern: "^tbl[A-Za-z0-9]{1,32}$" });
const fieldIdsProp = { type: "array", items: { type: "string", pattern: "^fld[A-Za-z0-9]{1,40}$" }, maxItems: 50,
  description: "Optional field_id projection list from feishu_base_fields." };
const spec = (description: string, properties: Data, required = Object.keys(properties)) =>
  ({ description, inputSchema: { type: "object", properties, required, additionalProperties: false } });

export const tools = {
  feishu_base_tables: spec("列出多维表格中的数据表（tbl...）。List tables in a Feishu Base. Returns canonical link.", {
    base: baseProp,
    offset: intProp("Pagination offset.", 0, 1_000_000, 0),
    limit: intProp("Page size 1..300.", 1, 300, 50),
  }, ["base"]),
  feishu_base_fields: spec("列出数据表字段（field_id、名称、类型），写入字段前必须先查。List fields of a Feishu Base table.", {
    base: baseProp, tableId: tableProp,
    offset: intProp("Pagination offset.", 0, 1_000_000, 0),
    limit: intProp("Page size 1..300.", 1, 300, 50),
  }, ["base", "tableId"]),
  feishu_base_records_query: spec("按条件查询多维表格记录。filter 使用 {logic, conditions:[[field, op, value?]]}，field 优先用 field_id；只读。Query Base records by field filter.", {
    base: baseProp, tableId: tableProp, fieldIds: fieldIdsProp,
    filter: {
      type: "object",
      description: "Official Base filter tuple JSON. Operators: == != > >= < <= intersects disjoint (3 items), empty non_empty (2 items). Dates use ExactDate(YYYY-MM-DD).",
      properties: {
        logic: { type: "string", enum: ["and", "or"] },
        conditions: { type: "array", minItems: 1, maxItems: 20, items: { type: "array" } },
      },
      required: ["conditions"],
    },
    sort: { type: "array", maxItems: 10, items: { type: "object", properties: { field: { type: "string" }, desc: { type: "boolean" } }, required: ["field"], additionalProperties: false } },
    offset: intProp("Pagination offset.", 0, 1_000_000, 0),
    limit: intProp("Page size 1..100.", 1, 100, 20),
  }, ["base", "tableId"]),
  feishu_base_record_get: spec("按 record_id 回查单条多维表格记录，核对字段值。Read one Base record by record_id.", {
    base: baseProp, tableId: tableProp,
    recordId: prop("Record ID starting with rec.", { pattern: "^rec[A-Za-z0-9]{1,40}$" }),
    fieldIds: fieldIdsProp,
  }, ["base", "tableId", "recordId"]),
  feishu_base_record_update: spec("按明确指令更新已存在的一条记录字段（不新增记录），fields 键用 field_id。更新后自动回查 verified，结果不明禁止重发。Update fields of one existing Base record with read-back verification.", {
    base: baseProp, tableId: tableProp,
    recordId: prop("Existing record ID starting with rec.", { pattern: "^rec[A-Za-z0-9]{1,40}$" }),
    fields: { type: "object", description: "Map of field_id -> CellValue (text string, number, select string array, checkbox boolean, datetime string, [{id}] for user/group/link, {lng,lat}, or null to clear). Never write read-only formula/lookup/auto_number/system fields." },
  }, ["base", "tableId", "recordId", "fields"]),
  feishu_doc_get: spec("读取飞书文档（/docx/ 或 /wiki/）正文与当前 revisionId。simple 返回 Markdown；with-ids 按官方 CLI 规则返回含块 ID 的 XML。读改前必先调用。Fetch Feishu docx/wiki content and revisionId.", {
    doc: prop("Docx/Wiki bare token or https://...feishu.cn/docx/<token> or /wiki/<token> URL."),
    detail: { type: "string", enum: ["simple", "with-ids"], default: "simple", description: "simple=Markdown for reading/str_replace pattern; with-ids=XML export with block ID attributes (official CLI requires xml for with-ids) before block_insert_after/block_replace." },
  }, ["doc"]),
  feishu_doc_update: spec("按明确指令修改飞书文档并回查。revisionId 必须来自刚读取的正整数（禁止 -1/0）；content 只放纯文本/Markdown，禁止图片/文件/白板/HTML 块标记。Update Feishu doc with optimistic revision lock and read-back verification.", {
    doc: prop("Docx/Wiki bare token or URL."),
    command: { type: "string", enum: ["str_replace", "append", "block_insert_after", "block_replace"] },
    revisionId: { type: "integer", minimum: 1, description: "Current positive revision_id from feishu_doc_get. Never pass -1 or 0." },
    content: prop("Plain text or Markdown body (str_replace: new inline text, omit or '' to delete match; other commands: required).", { maxLength: 20000 }),
    pattern: prop("str_replace only: exact inline text copied verbatim from feishu_doc_get detail=simple Markdown (1..2000 chars, keep existing backslash escapes, no newlines).", { minLength: 1, maxLength: 2000 }),
    blockId: prop("Block ID from feishu_doc_get detail=with-ids (required for block_insert_after/block_replace; forbidden for others).", { pattern: "^[A-Za-z0-9]{1,64}$" }),
  }, ["doc", "command", "revisionId"]),
};
