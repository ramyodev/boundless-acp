import type { BoundlessCatalogModel, BoundlessChatUsage } from "./api.js";
import type { BoundlessCatalogFilter } from "./config.js";

export const CONFIG_ID_MODEL = "model";
export const CONFIG_ID_REASONING = "reasoning_effort";
export const CONFIG_ID_CATALOG_FILTER = "catalog_filter";

export interface AcpSelectOption {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
}

export interface AcpSessionConfigOption {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly category?: string;
  readonly type: "select";
  readonly currentValue: string;
  readonly options: ReadonlyArray<AcpSelectOption>;
}

export interface AcpModelInfo {
  readonly modelId: string;
  readonly name: string;
  readonly description?: string | null;
  readonly _meta?: Record<string, unknown>;
}

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "Off",
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

function formatEffortLabel(effort: string): string {
  const known = EFFORT_LABELS[effort.toLowerCase()];
  if (known !== undefined) return known;
  return effort.slice(0, 1).toUpperCase() + effort.slice(1);
}

export function extractReasoningEfforts(model: BoundlessCatalogModel | undefined): {
  readonly efforts: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly defaultEffort?: string;
} {
  if (!model?.reasoning?.values || model.reasoning.values.length === 0) {
    return { efforts: [] };
  }
  const seen = new Set<string>();
  const efforts: Array<{ readonly value: string; readonly label: string }> = [];
  for (const item of model.reasoning.values) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    efforts.push({ value: trimmed, label: formatEffortLabel(trimmed) });
  }
  if (efforts.length === 0) return { efforts: [] };

  const defaultEffort = seen.has("medium")
    ? "medium"
    : seen.has("high")
      ? "high"
      : (efforts.find((e) => e.value !== "none")?.value ?? efforts[0]!.value);

  return { efforts, defaultEffort };
}

export function modelSupportsTools(model: BoundlessCatalogModel | undefined): boolean {
  if (!model) return true;
  if (Array.isArray(model.supports) && model.supports.length > 0) {
    return model.supports.includes("tool-use");
  }
  return true;
}

export function modelSupportsVision(model: BoundlessCatalogModel | undefined): boolean {
  if (!model?.supports) return false;
  return model.supports.includes("vision") || model.supports.includes("image input");
}

export function modelIsZdr(model: BoundlessCatalogModel): boolean {
  return model.data_retention?.toLowerCase() === "zdr";
}

export function modelIsAbliterated(model: BoundlessCatalogModel): boolean {
  if (model.supports?.includes("abliterated")) return true;
  const lower = model.id.toLowerCase();
  return (
    lower.includes("abliterated") ||
    lower.includes("uncensored") ||
    lower.includes("cyber") ||
    model.access === "apply"
  );
}

export function filterCatalogModels(
  models: ReadonlyArray<BoundlessCatalogModel>,
  filter: BoundlessCatalogFilter,
): ReadonlyArray<BoundlessCatalogModel> {
  if (filter === "zdr") {
    const filtered = models.filter(modelIsZdr);
    return filtered.length > 0 ? filtered : models;
  }
  if (filter === "abliterated") {
    const filtered = models.filter(modelIsAbliterated);
    return filtered.length > 0 ? filtered : models;
  }
  return models;
}

export function estimateCostUsd(
  model: BoundlessCatalogModel | undefined,
  usage: BoundlessChatUsage,
): number | undefined {
  const inputRate = model?.pricing?.input;
  const outputRate = model?.pricing?.output;
  if (typeof inputRate !== "number" && typeof outputRate !== "number") return undefined;

  const cachedTokens = Math.min(usage.promptTokens, usage.cachedInputTokens ?? 0);
  const uncachedTokens = Math.max(0, usage.promptTokens - cachedTokens);
  const cachedRate =
    typeof model?.pricing?.cachedInput === "number" ? model.pricing.cachedInput : (inputRate ?? 0);

  const inputCost = ((inputRate ?? 0) * uncachedTokens + cachedRate * cachedTokens) / 1_000_000;
  const outputCost = ((outputRate ?? 0) * usage.completionTokens) / 1_000_000;
  const total = inputCost + outputCost;
  return Number.isFinite(total) && total >= 0 ? Math.round(total * 1_000_000) / 1_000_000 : undefined;
}

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return Number.isInteger(m) ? `${m}M ctx` : `${Math.round(m * 10) / 10}M ctx`;
  }
  return `${Math.round(tokens / 1000)}k ctx`;
}

function formatModelDescription(model: BoundlessCatalogModel): string | null {
  const parts: Array<string> = [];
  if (model.owned_by?.trim()) parts.push(model.owned_by.trim());
  if (typeof model.context_length === "number" && model.context_length > 0) {
    parts.push(formatContext(model.context_length));
  }
  if (typeof model.pricing?.input === "number" && typeof model.pricing?.output === "number") {
    parts.push(`$${model.pricing.input}/$${model.pricing.output} per 1M`);
  }
  if (modelIsZdr(model)) parts.push("ZDR");
  if (parts.length > 0) return parts.join(" · ");
  return model.description?.trim() || null;
}

export function toAcpModelInfo(model: BoundlessCatalogModel): AcpModelInfo {
  const { efforts, defaultEffort } = extractReasoningEfforts(model);
  const meta: Record<string, unknown> = {
    supportsReasoningEffort: efforts.length > 0,
    ...(efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
    ...(defaultEffort ? { reasoningEffort: defaultEffort } : {}),
    ...(typeof model.context_length === "number" ? { contextLength: model.context_length } : {}),
    ...(model.owned_by ? { ownedBy: model.owned_by } : {}),
    ...(model.data_retention ? { dataRetention: model.data_retention } : {}),
    ...(modelSupportsVision(model) ? { supportsVision: true } : {}),
    supportsTools: modelSupportsTools(model),
  };

  return {
    modelId: model.id,
    name: model.name?.trim() || model.id,
    description: formatModelDescription(model),
    _meta: meta,
  };
}

export function buildSessionConfigOptions(input: {
  readonly models: ReadonlyArray<BoundlessCatalogModel>;
  readonly currentModelId: string;
  readonly reasoningEffort?: string;
  readonly catalogFilter: BoundlessCatalogFilter;
}): ReadonlyArray<AcpSessionConfigOption> {
  const activeModel = input.models.find((m) => m.id === input.currentModelId);
  const options: Array<AcpSessionConfigOption> = [];

  if (input.models.length > 0) {
    options.push({
      id: CONFIG_ID_MODEL,
      name: "Model",
      description: "Boundless model from your live account catalog.",
      category: "model",
      type: "select",
      currentValue: input.currentModelId,
      options: input.models.map((model) => ({
        value: model.id,
        name: model.name?.trim() || model.id,
        ...(formatModelDescription(model) ? { description: formatModelDescription(model)! } : {}),
      })),
    });
  }

  const { efforts, defaultEffort } = extractReasoningEfforts(activeModel);
  if (efforts.length > 0) {
    const validEffort =
      input.reasoningEffort && efforts.some((e) => e.value === input.reasoningEffort)
        ? input.reasoningEffort
        : (defaultEffort ?? efforts[0]!.value);
    options.push({
      id: CONFIG_ID_REASONING,
      name: "Reasoning",
      description: "Reasoning effort level supported by the selected Boundless model.",
      category: "thought_level",
      type: "select",
      currentValue: validEffort,
      options: efforts.map((effort) => ({ value: effort.value, name: effort.label })),
    });
  }

  options.push({
    id: CONFIG_ID_CATALOG_FILTER,
    name: "Catalog",
    description: "Filter Boundless models by retention or Defensive Access catalog.",
    category: "other",
    type: "select",
    currentValue: input.catalogFilter,
    options: [
      { value: "all", name: "All models" },
      { value: "zdr", name: "ZDR only" },
      { value: "abliterated", name: "Uncensored / Cyber" },
    ],
  });

  return options;
}

const PREFERRED_DEFAULTS = [
  "deepseek/deepseek-v4.1-flash-1214",
  "deepseek/deepseek-v4.1-flash-1017",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.3",
  "z-ai/glm-5.3-flash",
  "thinkingmachines/inkling-2-mini",
  "amazon/ergo",
  "boundless/kimi-k3.1-pro-abliterated",
  "boundless/deepseek-v4.1-flash-1214-abliterated",
  "boundless/ergo-cyber",
  "anthropic/claude-opus-5.6",
  "anthropic/claude-sonnet-5.6",
  "openai/gpt-6.2-astra",
  "openai/gpt-6.2-sol",
  "anthropic/claude-fable-5.2",
];

export function sortCatalogModels(
  models: ReadonlyArray<BoundlessCatalogModel>,
  options?: {
    readonly pinnedModels?: ReadonlyArray<string>;
    readonly defaultModel?: string;
  },
): ReadonlyArray<BoundlessCatalogModel> {
  const pinnedOrder = new Map<string, number>();
  let idx = 0;
  for (const id of options?.pinnedModels ?? []) {
    if (!pinnedOrder.has(id)) pinnedOrder.set(id, idx++);
  }
  if (options?.defaultModel && !pinnedOrder.has(options.defaultModel)) {
    pinnedOrder.set(options.defaultModel, idx++);
  }

  const preferredOrder = new Map<string, number>(PREFERRED_DEFAULTS.map((id, i) => [id, i]));

  const rankOf = (model: BoundlessCatalogModel): number => {
    const pinned = pinnedOrder.get(model.id);
    if (pinned !== undefined) return pinned;
    const preferred = preferredOrder.get(model.id);
    if (preferred !== undefined) return 1_000 + preferred;
    if (modelIsZdr(model) && modelSupportsTools(model)) return 2_000;
    return modelSupportsTools(model) ? 3_000 : 5_000;
  };

  return [...models].sort((a, b) => {
    const rankDiff = rankOf(a) - rankOf(b);
    if (rankDiff !== 0) return rankDiff;
    const outA = a.pricing?.output ?? Number.MAX_SAFE_INTEGER;
    const outB = b.pricing?.output ?? Number.MAX_SAFE_INTEGER;
    if (outA !== outB) return outA - outB;
    return a.id.localeCompare(b.id);
  });
}

export function pickDefaultModelId(
  models: ReadonlyArray<BoundlessCatalogModel>,
  configuredDefault?: string,
): string {
  if (configuredDefault && models.some((m) => m.id === configuredDefault)) {
    return configuredDefault;
  }
  for (const preferred of PREFERRED_DEFAULTS) {
    if (models.some((m) => m.id === preferred)) return preferred;
  }
  const withTools = models.find((m) => modelSupportsTools(m));
  if (withTools) return withTools.id;
  return models[0]?.id ?? configuredDefault ?? "deepseek/deepseek-v4.1-flash-1214";
}
