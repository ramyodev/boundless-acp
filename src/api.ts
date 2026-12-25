import type { ResolvedBoundlessEndpoints } from "./config.js";

export const USER_AGENT = "boundless-acp/0.1.0 (+https://boundless.md)";

export interface BoundlessModelReasoning {
  readonly always_reasons?: boolean | null;
  readonly parameter?: string | null;
  readonly values?: ReadonlyArray<string> | null;
}

export interface BoundlessModelPricing {
  readonly input?: number | null;
  readonly cachedInput?: number | null;
  readonly output?: number | null;
}

export interface BoundlessCatalogModel {
  readonly id: string;
  readonly name?: string | null;
  readonly description?: string | null;
  readonly owned_by?: string | null;
  readonly created?: number | null;
  readonly context_length?: number | null;
  readonly data_retention?: string | null;
  readonly access?: string | null;
  readonly reasoning?: BoundlessModelReasoning | null;
  readonly pricing?: BoundlessModelPricing | null;
  readonly supports?: ReadonlyArray<string> | null;
}

export interface BoundlessToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

export type BoundlessContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image_url"; readonly image_url: { readonly url: string } };

export interface BoundlessToolCallPayload {
  readonly id: string;
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}

export type BoundlessChatMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string | ReadonlyArray<BoundlessContentPart> }
  | {
      readonly role: "assistant";
      readonly content: string | null;
      readonly reasoning_content?: string;
      readonly tool_calls?: ReadonlyArray<BoundlessToolCallPayload>;
    }
  | {
      readonly role: "tool";
      readonly tool_call_id: string;
      readonly name?: string;
      readonly content: string;
    };

export interface BoundlessChatUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly cachedInputTokens?: number;
  readonly reasoningTokens?: number;
}

export type BoundlessStreamEvent =
  | { readonly type: "model"; readonly model: string }
  | { readonly type: "reasoning_delta"; readonly text: string }
  | { readonly type: "text_delta"; readonly text: string }
  | {
      readonly type: "tool_call_delta";
      readonly index: number;
      readonly id?: string;
      readonly name?: string;
      readonly argumentsDelta?: string;
    }
  | { readonly type: "usage"; readonly usage: BoundlessChatUsage }
  | { readonly type: "finish"; readonly reason: string };

export class BoundlessApiError extends Error {
  readonly operation: string;
  readonly status?: number;
  readonly retryAfterSeconds?: number;

  constructor(input: {
    readonly operation: string;
    readonly detail: string;
    readonly status?: number;
    readonly retryAfterSeconds?: number;
    readonly cause?: unknown;
  }) {
    super(input.detail, input.cause !== undefined ? { cause: input.cause } : undefined);
    this.name = "BoundlessApiError";
    this.operation = input.operation;
    this.status = input.status;
    this.retryAfterSeconds = input.retryAfterSeconds;
  }

  get isAuthError(): boolean {
    return this.status === 401;
  }

  get isQuotaError(): boolean {
    return this.status === 402 || this.status === 429;
  }
}

const MODELS_TIMEOUT_MS = 25_000;
const CATALOG_TIMEOUT_MS = 8_000;
const CHAT_TIMEOUT_MS = 5 * 60_000;
const MAX_ERROR_DETAIL_LENGTH = 500;
const EXCLUDED_NON_AGENT_MODELS = new Set(["convaiinnovations/laya"]);

interface PublicCatalogRow {
  readonly id: string;
  readonly name?: string | null;
  readonly bestFor?: string | null;
  readonly contextTokens?: number | null;
  readonly inputPerMillionTokens?: number | null;
  readonly cachedInputPerMillionTokens?: number | null;
  readonly outputPerMillionTokens?: number | null;
  readonly dataRetention?: string | null;
  readonly access?: string | null;
  readonly serving?: boolean | null;
  readonly supports?: ReadonlyArray<string> | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
  const trimmed = apiKey.trim();
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
  if (trimmed.length > 0) {
    headers["Authorization"] = `Bearer ${trimmed}`;
  }
  return headers;
}

function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get("retry-after")?.trim();
  if (!raw) return undefined;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric >= 0) return Math.ceil(numeric);
  const parsedMs = Date.parse(raw);
  if (Number.isFinite(parsedMs)) {
    const delta = Math.ceil((parsedMs - Date.now()) / 1000);
    return delta > 0 ? delta : undefined;
  }
  return undefined;
}

function extractErrorMessage(bodyText: string): string | undefined {
  const trimmed = bodyText.trim();
  if (!trimmed) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      if (isRecord(parsed["error"]) && typeof parsed["error"]["message"] === "string") {
        return parsed["error"]["message"];
      }
      if (typeof parsed["error"] === "string") return parsed["error"];
      if (typeof parsed["message"] === "string") return parsed["message"];
      if (typeof parsed["detail"] === "string") return parsed["detail"];
    }
  } catch {
    // Plain text error body
  }
  return trimmed;
}

function describeHttpFailure(status: number, message: string | undefined): string {
  const prefix =
    status === 401
      ? "Boundless rejected the API key"
      : status === 402
        ? "Boundless account credits are exhausted (add credits at https://inference.boundless.network/)"
        : status === 403
          ? "Boundless denied access to this model or endpoint"
          : status === 404
            ? "Boundless couldn't find that model or endpoint"
            : status === 429
              ? "Boundless rate or quota limit reached"
              : `Boundless returned HTTP ${status}`;
  const detail = message?.trim().slice(0, MAX_ERROR_DETAIL_LENGTH);
  return detail ? `${prefix}: ${detail}` : `${prefix}.`;
}

async function fetchWithTimeout(
  operation: string,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error("Request timed out")), timeoutMs);
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeout);
      throw new DOMException("Aborted", "AbortError");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  try {
    return await fetch(url, {
      ...init,
      redirect: "error",
      signal: controller.signal,
    });
  } catch (cause) {
    if (externalSignal?.aborted) {
      throw cause;
    }
    throw new BoundlessApiError({
      operation,
      detail: "Couldn't reach Boundless. Check the base URL and your network connection.",
      cause,
    });
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

async function throwHttpError(operation: string, response: Response): Promise<never> {
  const text = await response.text().catch(() => "");
  const message = extractErrorMessage(text);
  throw new BoundlessApiError({
    operation,
    status: response.status,
    retryAfterSeconds: parseRetryAfter(response.headers),
    detail: describeHttpFailure(response.status, message),
  });
}

async function fetchPublicCatalog(
  catalogUrl: string,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, PublicCatalogRow>> {
  const byId = new Map<string, PublicCatalogRow>();
  try {
    const response = await fetchWithTimeout(
      "fetchPublicCatalog",
      catalogUrl,
      { method: "GET", headers: { Accept: "application/json", "User-Agent": USER_AGENT } },
      CATALOG_TIMEOUT_MS,
      signal,
    );
    if (!response.ok) return byId;
    const json: unknown = await response.json().catch(() => undefined);
    const list = isRecord(json) && Array.isArray(json["data"]) ? json["data"] : [];
    for (const item of list) {
      if (!isRecord(item) || typeof item["id"] !== "string") continue;
      const id = item["id"].trim();
      if (!id) continue;
      byId.set(id, item as unknown as PublicCatalogRow);
    }
  } catch {
    // Public catalog is best-effort enrichment; /v1/models is authoritative.
  }
  return byId;
}

function parseReasoning(raw: unknown): BoundlessModelReasoning | null {
  if (!isRecord(raw)) return null;
  const rawValues = Array.isArray(raw["values"])
    ? raw["values"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : [];
  if (rawValues.length === 0) return null;
  return {
    always_reasons: typeof raw["always_reasons"] === "boolean" ? raw["always_reasons"] : null,
    parameter: typeof raw["parameter"] === "string" ? raw["parameter"] : "reasoning_effort",
    values: rawValues,
  };
}

export async function fetchModels(input: {
  readonly endpoints: ResolvedBoundlessEndpoints;
  readonly apiKey: string;
  readonly signal?: AbortSignal;
}): Promise<ReadonlyArray<BoundlessCatalogModel>> {
  const [modelsResponse, catalogById] = await Promise.all([
    fetchWithTimeout(
      "fetchModels",
      input.endpoints.modelsUrl,
      { method: "GET", headers: buildAuthHeaders(input.apiKey) },
      MODELS_TIMEOUT_MS,
      input.signal,
    ),
    fetchPublicCatalog(input.endpoints.catalogUrl, input.signal),
  ]);

  if (!modelsResponse.ok) return throwHttpError("fetchModels", modelsResponse);

  const json: unknown = await modelsResponse.json().catch((cause) => {
    throw new BoundlessApiError({
      operation: "fetchModels",
      detail: "Boundless returned an unreadable models response.",
      cause,
    });
  });

  const rawList = Array.isArray(json)
    ? json
    : isRecord(json) && Array.isArray(json["data"])
      ? json["data"]
      : [];

  // Collect canonical prefixed IDs so bare short aliases (e.g. "glm-5.3" when "z-ai/glm-5.3" exists) are deduplicated.
  const prefixedSuffixes = new Set<string>();
  for (const item of rawList) {
    if (!isRecord(item) || typeof item["id"] !== "string") continue;
    const id = item["id"].trim();
    const slashIdx = id.indexOf("/");
    if (slashIdx > 0 && slashIdx < id.length - 1) {
      prefixedSuffixes.add(id.slice(slashIdx + 1));
    }
  }

  const seen = new Set<string>();
  const models: Array<BoundlessCatalogModel> = [];

  for (const item of rawList) {
    if (!isRecord(item) || typeof item["id"] !== "string") continue;
    const id = item["id"].trim();
    if (!id || seen.has(id) || EXCLUDED_NON_AGENT_MODELS.has(id)) continue;
    if (!id.includes("/") && prefixedSuffixes.has(id)) continue;

    seen.add(id);
    const catalog = catalogById.get(id);
    const rawPricing = isRecord(item["pricing"]) ? item["pricing"] : undefined;
    const inputRate =
      typeof rawPricing?.["input"] === "number"
        ? rawPricing["input"]
        : typeof catalog?.inputPerMillionTokens === "number"
          ? catalog.inputPerMillionTokens
          : null;
    const outputRate =
      typeof rawPricing?.["output"] === "number"
        ? rawPricing["output"]
        : typeof catalog?.outputPerMillionTokens === "number"
          ? catalog.outputPerMillionTokens
          : null;
    const cachedInputRate =
      typeof catalog?.cachedInputPerMillionTokens === "number"
        ? catalog.cachedInputPerMillionTokens
        : null;

    const contextLength =
      typeof item["context_length"] === "number"
        ? item["context_length"]
        : typeof catalog?.contextTokens === "number"
          ? catalog.contextTokens
          : null;

    const dataRetention =
      typeof item["data_retention"] === "string"
        ? item["data_retention"]
        : typeof catalog?.dataRetention === "string"
          ? catalog.dataRetention
          : null;

    const supports = Array.isArray(catalog?.supports)
      ? catalog.supports.filter((s): s is string => typeof s === "string")
      : null;

    models.push({
      id,
      name: catalog?.name?.trim() || (typeof item["name"] === "string" ? item["name"].trim() : null),
      description: catalog?.bestFor?.trim() || null,
      owned_by: typeof item["owned_by"] === "string" ? item["owned_by"].trim() : null,
      created: typeof item["created"] === "number" ? item["created"] : null,
      context_length: contextLength,
      data_retention: dataRetention,
      access: catalog?.access ?? null,
      reasoning: parseReasoning(item["reasoning"]),
      pricing:
        inputRate !== null || outputRate !== null || cachedInputRate !== null
          ? { input: inputRate, cachedInput: cachedInputRate, output: outputRate }
          : null,
      supports,
    });
  }

  return models;
}

function parseUsageObject(raw: unknown): BoundlessChatUsage | undefined {
  if (!isRecord(raw)) return undefined;
  const promptTokens =
    typeof raw["prompt_tokens"] === "number"
      ? raw["prompt_tokens"]
      : typeof raw["input_tokens"] === "number"
        ? raw["input_tokens"]
        : undefined;
  const completionTokens =
    typeof raw["completion_tokens"] === "number"
      ? raw["completion_tokens"]
      : typeof raw["output_tokens"] === "number"
        ? raw["output_tokens"]
        : undefined;
  const totalTokens =
    typeof raw["total_tokens"] === "number"
      ? raw["total_tokens"]
      : promptTokens !== undefined || completionTokens !== undefined
        ? (promptTokens ?? 0) + (completionTokens ?? 0)
        : undefined;
  if (totalTokens === undefined) return undefined;
  const promptDetails = isRecord(raw["prompt_tokens_details"])
    ? raw["prompt_tokens_details"]
    : undefined;
  const completionDetails = isRecord(raw["completion_tokens_details"])
    ? raw["completion_tokens_details"]
    : undefined;
  const cachedInputTokens =
    typeof promptDetails?.["cached_tokens"] === "number"
      ? promptDetails["cached_tokens"]
      : typeof raw["cache_read_input_tokens"] === "number"
        ? raw["cache_read_input_tokens"]
        : undefined;
  const reasoningTokens =
    typeof completionDetails?.["reasoning_tokens"] === "number"
      ? completionDetails["reasoning_tokens"]
      : undefined;
  return {
    promptTokens: Math.max(0, Math.round(promptTokens ?? 0)),
    completionTokens: Math.max(0, Math.round(completionTokens ?? 0)),
    totalTokens: Math.max(0, Math.round(totalTokens)),
    ...(cachedInputTokens !== undefined
      ? { cachedInputTokens: Math.max(0, Math.round(cachedInputTokens)) }
      : {}),
    ...(reasoningTokens !== undefined
      ? { reasoningTokens: Math.max(0, Math.round(reasoningTokens)) }
      : {}),
  };
}

export function parseSsePayload(data: string): ReadonlyArray<BoundlessStreamEvent> {
  const trimmed = data.trim();
  if (!trimmed || trimmed === "[DONE]") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  if (isRecord(parsed["error"])) {
    const message =
      typeof parsed["error"]["message"] === "string"
        ? parsed["error"]["message"]
        : "Boundless stream returned an error.";
    throw new BoundlessApiError({ operation: "streamChatCompletion", detail: message });
  }

  const events: Array<BoundlessStreamEvent> = [];
  if (typeof parsed["model"] === "string" && parsed["model"].trim().length > 0) {
    events.push({ type: "model", model: parsed["model"].trim() });
  }
  const usage = parseUsageObject(parsed["usage"]);
  if (usage) events.push({ type: "usage", usage });

  const choices = parsed["choices"];
  if (!Array.isArray(choices) || choices.length === 0) return events;
  const first = choices[0];
  if (!isRecord(first)) return events;

  const delta = isRecord(first["delta"]) ? first["delta"] : undefined;
  if (delta) {
    const reasoning =
      typeof delta["reasoning_content"] === "string"
        ? delta["reasoning_content"]
        : typeof delta["reasoning"] === "string"
          ? delta["reasoning"]
          : undefined;
    if (reasoning) events.push({ type: "reasoning_delta", text: reasoning });
    if (typeof delta["content"] === "string" && delta["content"].length > 0) {
      events.push({ type: "text_delta", text: delta["content"] });
    }
    const toolCalls = delta["tool_calls"];
    if (Array.isArray(toolCalls)) {
      for (const entry of toolCalls) {
        if (!isRecord(entry)) continue;
        const index = typeof entry["index"] === "number" ? entry["index"] : 0;
        const id =
          typeof entry["id"] === "string" && entry["id"].length > 0 ? entry["id"] : undefined;
        const fn = isRecord(entry["function"]) ? entry["function"] : undefined;
        const name =
          typeof fn?.["name"] === "string" && fn["name"].length > 0 ? fn["name"] : undefined;
        const argumentsDelta = typeof fn?.["arguments"] === "string" ? fn["arguments"] : undefined;
        events.push({
          type: "tool_call_delta",
          index,
          ...(id ? { id } : {}),
          ...(name ? { name } : {}),
          ...(argumentsDelta !== undefined ? { argumentsDelta } : {}),
        });
      }
    }
  }

  const finishReason = first["finish_reason"];
  if (typeof finishReason === "string" && finishReason.length > 0) {
    events.push({ type: "finish", reason: finishReason });
  }
  return events;
}

export async function streamChatCompletion(input: {
  readonly endpoints: ResolvedBoundlessEndpoints;
  readonly apiKey: string;
  readonly model: string;
  readonly messages: ReadonlyArray<BoundlessChatMessage>;
  readonly tools?: ReadonlyArray<BoundlessToolDefinition>;
  readonly reasoningEffort?: string;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
  readonly onEvent: (event: BoundlessStreamEvent) => void | Promise<void>;
}): Promise<void> {
  const body: Record<string, unknown> = {
    model: input.model,
    messages: input.messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (input.tools && input.tools.length > 0) {
    body["tools"] = input.tools;
    body["tool_choice"] = "auto";
  }
  if (input.reasoningEffort) {
    body["reasoning_effort"] = input.reasoningEffort;
  }
  if (input.maxTokens !== undefined && input.maxTokens > 0) {
    body["max_tokens"] = input.maxTokens;
  }

  const response = await fetchWithTimeout(
    "streamChatCompletion",
    input.endpoints.chatCompletionsUrl,
    {
      method: "POST",
      headers: {
        ...buildAuthHeaders(input.apiKey),
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
      },
      body: JSON.stringify(body),
    },
    CHAT_TIMEOUT_MS,
    input.signal,
  );
  if (!response.ok) return throwHttpError("streamChatCompletion", response);

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("application/json")) {
    const json: unknown = await response.json().catch((cause) => {
      throw new BoundlessApiError({
        operation: "streamChatCompletion",
        detail: "Boundless returned an unreadable JSON chat response.",
        cause,
      });
    });
    if (!isRecord(json)) return;
    if (typeof json["model"] === "string" && json["model"].trim().length > 0) {
      await input.onEvent({ type: "model", model: json["model"].trim() });
    }
    const usage = parseUsageObject(json["usage"]);
    if (usage) await input.onEvent({ type: "usage", usage });
    const choices = json["choices"];
    const first = Array.isArray(choices) && isRecord(choices[0]) ? choices[0] : undefined;
    const msg = first && isRecord(first["message"]) ? first["message"] : undefined;
    if (msg) {
      const reasoning =
        typeof msg["reasoning_content"] === "string"
          ? msg["reasoning_content"]
          : typeof msg["reasoning"] === "string"
            ? msg["reasoning"]
            : undefined;
      if (reasoning) await input.onEvent({ type: "reasoning_delta", text: reasoning });
      if (typeof msg["content"] === "string" && msg["content"].length > 0) {
        await input.onEvent({ type: "text_delta", text: msg["content"] });
      }
      if (Array.isArray(msg["tool_calls"])) {
        for (let idx = 0; idx < msg["tool_calls"].length; idx += 1) {
          const entry = msg["tool_calls"][idx];
          if (!isRecord(entry)) continue;
          const fn = isRecord(entry["function"]) ? entry["function"] : undefined;
          await input.onEvent({
            type: "tool_call_delta",
            index: idx,
            ...(typeof entry["id"] === "string" ? { id: entry["id"] } : {}),
            ...(typeof fn?.["name"] === "string" ? { name: fn["name"] } : {}),
            ...(typeof fn?.["arguments"] === "string" ? { argumentsDelta: fn["arguments"] } : {}),
          });
        }
      }
    }
    if (typeof first?.["finish_reason"] === "string") {
      await input.onEvent({ type: "finish", reason: first["finish_reason"] });
    }
    return;
  }

  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: Array<string> = [];

  const flushEvent = async () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join("\n");
    dataLines = [];
    const events = parseSsePayload(payload);
    for (const event of events) {
      await input.onEvent(event);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line === "") {
          await flushEvent();
          continue;
        }
        if (line.startsWith(":")) continue;
        if (line.startsWith("data:")) {
          const content = line.slice(5);
          dataLines.push(content.startsWith(" ") ? content.slice(1) : content);
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.startsWith("data:")) {
      const content = buffer.slice(5);
      dataLines.push(content.startsWith(" ") ? content.slice(1) : content);
    }
    await flushEvent();
  } finally {
    reader.releaseLock();
  }
}

export async function completeChat(input: {
  readonly endpoints: ResolvedBoundlessEndpoints;
  readonly apiKey: string;
  readonly model: string;
  readonly messages: ReadonlyArray<BoundlessChatMessage>;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}): Promise<string> {
  const chunks: Array<string> = [];
  await streamChatCompletion({
    endpoints: input.endpoints,
    apiKey: input.apiKey,
    model: input.model,
    messages: input.messages,
    maxTokens: input.maxTokens,
    signal: input.signal,
    onEvent: (event) => {
      if (event.type === "text_delta") chunks.push(event.text);
    },
  });
  return chunks.join("");
}
