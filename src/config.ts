import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type BoundlessCatalogFilter = "all" | "zdr" | "abliterated";

export interface StoredBoundlessConfig {
  readonly apiKey?: string;
  readonly catalogFilter?: BoundlessCatalogFilter;
  readonly baseUrl?: string;
  readonly consoleUrl?: string;
  readonly defaultModel?: string;
  readonly pinnedModels?: ReadonlyArray<string>;
}

export interface ResolvedBoundlessConfig {
  readonly apiKey: string;
  readonly catalogFilter: BoundlessCatalogFilter;
  readonly baseUrl: string;
  readonly consoleUrl: string;
  readonly defaultModel?: string;
  readonly pinnedModels: ReadonlyArray<string>;
  readonly source: "env" | "file" | "boundless-credentials" | "keychain" | "none";
}

export interface ResolvedBoundlessEndpoints {
  readonly apiBaseUrl: string;
  readonly consoleOrigin: string;
  readonly modelsUrl: string;
  readonly catalogUrl: string;
  readonly chatCompletionsUrl: string;
}

export const DEFAULT_GATEWAY_BASE_URL = "https://api.inference.boundless.network/v1";
export const DEFAULT_CONSOLE_ORIGIN = "https://inference.boundless.network";
export const KEYCHAIN_SERVICE = "boundless";
export const KEYCHAIN_ACCOUNT = "BOUNDLESS_API_KEY";

export function isCatalogFilter(value: unknown): value is BoundlessCatalogFilter {
  return value === "all" || value === "zdr" || value === "abliterated";
}

export function getConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env["BOUNDLESS_ACP_CONFIG_DIR"]?.trim();
  if (explicit) return path.resolve(explicit);
  const xdg = env["XDG_CONFIG_HOME"]?.trim();
  if (xdg) return path.join(xdg, "boundless-acp");
  return path.join(os.homedir(), ".config", "boundless-acp");
}

export function getConfigFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getConfigDir(env), "config.json");
}

export function getSessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getConfigDir(env), "sessions");
}

function getBoundlessConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env["XDG_CONFIG_HOME"]?.trim();
  if (xdg) return path.join(xdg, "boundless");
  return path.join(os.homedir(), ".config", "boundless");
}

async function readBoundlessSharedCredentials(
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly apiKey?: string; readonly baseUrl?: string }> {
  const dir = getBoundlessConfigDir(env);
  try {
    const raw = await fs.readFile(path.join(dir, "credentials.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      const rec = parsed as Record<string, unknown>;
      const key = typeof rec["key"] === "string" ? rec["key"].trim() : "";
      const baseUrl = typeof rec["baseUrl"] === "string" ? rec["baseUrl"].trim() : "";
      if (key) return { apiKey: key, ...(baseUrl ? { baseUrl } : {}) };
    }
  } catch {
    // Fall through to api-key file.
  }

  try {
    const raw = (await fs.readFile(path.join(dir, "api-key"), "utf8")).trim();
    if (raw) return { apiKey: raw };
  } catch {
    // Not present.
  }

  return {};
}

export async function readKeyFromSystemStore(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  if (env["BOUNDLESS_ACP_DISABLE_KEYCHAIN"] === "1") return undefined;

  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync(
        "security",
        ["find-generic-password", "-a", KEYCHAIN_ACCOUNT, "-s", KEYCHAIN_SERVICE, "-w"],
        { timeout: 3_000 },
      );
      const trimmed = stdout.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    } catch {
      return undefined;
    }
  }

  if (process.platform === "linux") {
    try {
      const { stdout } = await execFileAsync(
        "secret-tool",
        ["lookup", "service", KEYCHAIN_SERVICE, "account", KEYCHAIN_ACCOUNT],
        { timeout: 3_000 },
      );
      const trimmed = stdout.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export async function saveKeyToSystemStore(apiKey: string): Promise<boolean> {
  const trimmed = apiKey.trim();
  if (!trimmed) return false;

  if (process.platform === "darwin") {
    const escaped = trimmed.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return await new Promise<boolean>((resolve) => {
      const child = spawn("security", ["-i"], { stdio: ["pipe", "ignore", "ignore"] });
      child.once("error", () => resolve(false));
      child.once("close", (code) => resolve(code === 0));
      child.stdin.end(
        `add-generic-password -a ${KEYCHAIN_ACCOUNT} -s ${KEYCHAIN_SERVICE} -U -w "${escaped}"\n`,
      );
    });
  }

  if (process.platform === "linux") {
    return await new Promise<boolean>((resolve) => {
      const child = spawn(
        "secret-tool",
        ["store", "--label=Boundless API key", "service", KEYCHAIN_SERVICE, "account", KEYCHAIN_ACCOUNT],
        { stdio: ["pipe", "ignore", "ignore"] },
      );
      child.once("error", () => resolve(false));
      child.once("close", (code) => resolve(code === 0));
      child.stdin.end(trimmed);
    });
  }

  return false;
}

export async function readStoredConfig(
  env: NodeJS.ProcessEnv = process.env,
): Promise<StoredBoundlessConfig> {
  const filePath = getConfigFilePath(env);
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    return {
      ...(typeof record["apiKey"] === "string" && record["apiKey"].trim().length > 0
        ? { apiKey: record["apiKey"].trim() }
        : {}),
      ...(isCatalogFilter(record["catalogFilter"]) ? { catalogFilter: record["catalogFilter"] } : {}),
      ...(typeof record["baseUrl"] === "string" && record["baseUrl"].trim().length > 0
        ? { baseUrl: record["baseUrl"].trim() }
        : {}),
      ...(typeof record["consoleUrl"] === "string" && record["consoleUrl"].trim().length > 0
        ? { consoleUrl: record["consoleUrl"].trim() }
        : {}),
      ...(typeof record["defaultModel"] === "string" && record["defaultModel"].trim().length > 0
        ? { defaultModel: record["defaultModel"].trim() }
        : {}),
      ...(Array.isArray(record["pinnedModels"])
        ? {
            pinnedModels: record["pinnedModels"]
              .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
              .map((v) => v.trim()),
          }
        : {}),
    };
  } catch {
    return {};
  }
}

export async function saveStoredConfig(
  config: StoredBoundlessConfig,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const dir = getConfigDir(env);
  const filePath = getConfigFilePath(env);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const cleaned: Record<string, unknown> = {};
  if (config.apiKey?.trim()) cleaned["apiKey"] = config.apiKey.trim();
  if (config.catalogFilter) cleaned["catalogFilter"] = config.catalogFilter;
  if (config.baseUrl?.trim()) cleaned["baseUrl"] = config.baseUrl.trim();
  if (config.consoleUrl?.trim()) cleaned["consoleUrl"] = config.consoleUrl.trim();
  if (config.defaultModel?.trim()) cleaned["defaultModel"] = config.defaultModel.trim();
  if (config.pinnedModels && config.pinnedModels.length > 0) {
    cleaned["pinnedModels"] = config.pinnedModels.map((m) => m.trim()).filter(Boolean);
  }
  await fs.writeFile(filePath, `${JSON.stringify(cleaned, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    await fs.chmod(filePath, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod.
  }
  return filePath;
}

export async function clearStoredConfig(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const filePath = getConfigFilePath(env);
  try {
    await fs.unlink(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function resolveConfig(options?: {
  readonly env?: NodeJS.ProcessEnv;
  readonly cliFilter?: BoundlessCatalogFilter;
  readonly cliBaseUrl?: string;
  readonly cliConsoleUrl?: string;
  readonly cliModel?: string;
  readonly cliPinnedModels?: ReadonlyArray<string>;
}): Promise<ResolvedBoundlessConfig> {
  const env = options?.env ?? process.env;
  const stored = await readStoredConfig(env);

  const envApiKey = (env["BOUNDLESS_API_KEY"] ?? "").trim();
  const storedApiKey = (stored.apiKey ?? "").trim();

  let apiKey = "";
  let source: ResolvedBoundlessConfig["source"] = "none";
  let sharedBaseUrl = "";

  if (envApiKey) {
    apiKey = envApiKey;
    source = "env";
  } else if (storedApiKey) {
    apiKey = storedApiKey;
    source = "file";
  } else {
    const shared = await readBoundlessSharedCredentials(env);
    if (shared.apiKey) {
      apiKey = shared.apiKey;
      sharedBaseUrl = shared.baseUrl ?? "";
      source = "boundless-credentials";
    } else {
      const keychainKey = await readKeyFromSystemStore(env);
      if (keychainKey) {
        apiKey = keychainKey;
        source = "keychain";
      }
    }
  }

  const envFilter = env["BOUNDLESS_CATALOG_FILTER"]?.trim();
  const catalogFilter: BoundlessCatalogFilter =
    options?.cliFilter ??
    (isCatalogFilter(envFilter) ? envFilter : undefined) ??
    stored.catalogFilter ??
    "all";

  const baseUrl =
    options?.cliBaseUrl?.trim() ||
    env["BOUNDLESS_BASE_URL"]?.trim() ||
    env["BOUNDLESS_GATEWAY_URL"]?.trim() ||
    stored.baseUrl?.trim() ||
    sharedBaseUrl ||
    "";

  const consoleUrl =
    options?.cliConsoleUrl?.trim() ||
    env["BOUNDLESS_CONSOLE"]?.trim() ||
    stored.consoleUrl?.trim() ||
    "";

  const defaultModel =
    options?.cliModel?.trim() ||
    env["BOUNDLESS_DEFAULT_MODEL"]?.trim() ||
    stored.defaultModel?.trim() ||
    undefined;

  const envPinned = (env["BOUNDLESS_PINNED_MODELS"] ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const pinnedModels = [
    ...new Set([
      ...(options?.cliPinnedModels ?? []),
      ...envPinned,
      ...(stored.pinnedModels ?? []),
    ]),
  ];

  return {
    apiKey,
    catalogFilter,
    baseUrl,
    consoleUrl,
    ...(defaultModel ? { defaultModel } : {}),
    pinnedModels,
    source,
  };
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

export function resolveEndpoints(input?: {
  readonly baseUrl?: string;
  readonly consoleUrl?: string;
}): ResolvedBoundlessEndpoints {
  const trimmedBase = stripTrailingSlashes(input?.baseUrl?.trim() ?? "");
  const apiBaseUrl =
    trimmedBase.length === 0
      ? DEFAULT_GATEWAY_BASE_URL
      : /\/v1$/i.test(trimmedBase)
        ? trimmedBase
        : `${trimmedBase}/v1`;

  const trimmedConsole = stripTrailingSlashes(input?.consoleUrl?.trim() ?? "");
  const consoleOrigin = trimmedConsole.length > 0 ? trimmedConsole : DEFAULT_CONSOLE_ORIGIN;

  return {
    apiBaseUrl,
    consoleOrigin,
    modelsUrl: `${apiBaseUrl}/models`,
    catalogUrl: `${consoleOrigin}/api/catalog`,
    chatCompletionsUrl: `${apiBaseUrl}/chat/completions`,
  };
}
