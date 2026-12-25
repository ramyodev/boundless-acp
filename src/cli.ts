#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import * as readline from "node:readline/promises";

import { AGENT_VERSION, BoundlessAcpServer } from "./acp.js";
import { fetchModels, USER_AGENT } from "./api.js";
import {
  clearStoredConfig,
  DEFAULT_CONSOLE_ORIGIN,
  getConfigFilePath,
  isCatalogFilter,
  resolveConfig,
  resolveEndpoints,
  saveKeyToSystemStore,
  saveStoredConfig,
  type BoundlessCatalogFilter,
} from "./config.js";

function printHelp(): void {
  process.stderr.write(
    [
      `boundless-acp v${AGENT_VERSION} — ACP coding agent for Boundless Inference (${DEFAULT_CONSOLE_ORIGIN})`,
      "",
      "Usage:",
      "  boundless-acp [serve] [--filter all|zdr|abliterated] [--base-url <url>] [--model <id>] [--pin <id>]",
      "  boundless-acp login      Sign in via browser or save a Boundless API key",
      "  boundless-acp logout     Remove saved boundless-acp config file",
      "  boundless-acp status     Check credentials and live model count",
      "  boundless-acp --version  Show version",
      "",
      "Environment variables:",
      "  BOUNDLESS_API_KEY         API key (falls back to macOS Keychain / ~/.config/boundless)",
      "  BOUNDLESS_CATALOG_FILTER  all | zdr | abliterated (default: all)",
      "  BOUNDLESS_BASE_URL        Optional custom gateway base URL",
      "  BOUNDLESS_CONSOLE         Optional custom console origin",
      "  BOUNDLESS_DEFAULT_MODEL   Optional default model ID",
      "  BOUNDLESS_PINNED_MODELS   Comma-separated model IDs to pin at the top of the picker",
      "",
    ].join("\n"),
  );
}

function parseFlags(args: ReadonlyArray<string>): {
  readonly command: string;
  readonly filter?: BoundlessCatalogFilter;
  readonly baseUrl?: string;
  readonly consoleUrl?: string;
  readonly model?: string;
  readonly pinnedModels: ReadonlyArray<string>;
  readonly help: boolean;
  readonly version: boolean;
} {
  let command = "serve";
  let filter: BoundlessCatalogFilter | undefined;
  let baseUrl: string | undefined;
  let consoleUrl: string | undefined;
  let model: string | undefined;
  const pinnedModels: Array<string> = [];
  let help = false;
  let version = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "-v" || arg === "--version") {
      version = true;
    } else if (arg === "--filter" && args[i + 1]) {
      const candidate = args[++i]!.trim();
      if (!isCatalogFilter(candidate)) {
        throw new Error(`Invalid --filter "${candidate}". Expected: all, zdr, or abliterated.`);
      }
      filter = candidate;
    } else if (arg === "--base-url" && args[i + 1]) {
      baseUrl = args[++i]!.trim();
    } else if (arg === "--console-url" && args[i + 1]) {
      consoleUrl = args[++i]!.trim();
    } else if (arg === "--model" && args[i + 1]) {
      model = args[++i]!.trim();
    } else if (arg === "--pin" && args[i + 1]) {
      pinnedModels.push(args[++i]!.trim());
    } else if (!arg.startsWith("-") && command === "serve") {
      command = arg;
    }
  }

  return { command, filter, baseUrl, consoleUrl, model, pinnedModels, help, version };
}

async function runBrowserSignIn(consoleOrigin: string): Promise<string> {
  const req = (url: string, init: RequestInit = {}) =>
    fetch(url, { ...init, headers: { "user-agent": USER_AGENT, ...(init.headers as Record<string, string>) } });

  const setupRes = await req(`${consoleOrigin}/api/setup`);
  if (!setupRes.ok) throw new Error(`Boundless setup discovery failed (HTTP ${setupRes.status}).`);
  const setup = (await setupRes.json()) as { clientId: string; issuer: string };
  const issuer = new URL(setup.issuer).origin;

  const metaRes = await req(`${issuer}/.well-known/oauth-authorization-server`);
  if (!metaRes.ok) throw new Error(`OAuth discovery failed (HTTP ${metaRes.status}).`);
  const meta = (await metaRes.json()) as {
    device_authorization_endpoint?: string;
    token_endpoint?: string;
  };
  if (!meta.device_authorization_endpoint || !meta.token_endpoint) {
    throw new Error("Authorization server did not advertise device flow endpoints.");
  }

  const grantRes = await req(meta.device_authorization_endpoint, {
    method: "POST",
    body: new URLSearchParams({ client_id: setup.clientId, scope: "profile" }),
  });
  if (!grantRes.ok) throw new Error(`Device sign-in failed to start (HTTP ${grantRes.status}).`);
  const grant = (await grantRes.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    interval?: number;
    expires_in?: number;
  };

  const verificationComplete = grant.verification_uri_complete ?? grant.verification_uri;
  const approvalUrl = `${consoleOrigin}/authorize?${new URLSearchParams({
    redirect_url: verificationComplete,
    user_code: grant.user_code,
  })}`;

  process.stdout.write(`\nVerification code: ${grant.user_code}\n`);
  process.stdout.write(`Approve in browser: ${approvalUrl}\n`);
  try {
    if (process.platform === "darwin") execFileSync("open", [approvalUrl], { stdio: "ignore" });
    else if (process.platform === "linux") execFileSync("xdg-open", [approvalUrl], { stdio: "ignore" });
  } catch {
    // User can open the printed URL manually.
  }

  let interval = Math.max(grant.interval ?? 5, 1);
  const expiresAt = Date.now() + (grant.expires_in ?? 600) * 1000;
  process.stdout.write("Waiting for browser approval...\n");

  let accessToken = "";
  while (Date.now() < expiresAt) {
    await new Promise((r) => setTimeout(r, interval * 1000));
    const tokenRes = await req(meta.token_endpoint, {
      method: "POST",
      body: new URLSearchParams({
        client_id: setup.clientId,
        device_code: grant.device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }),
    });
    const body = (await tokenRes.json().catch(() => ({}))) as {
      access_token?: string;
      error?: string;
    };
    if (tokenRes.ok && body.access_token) {
      accessToken = body.access_token;
      break;
    }
    if (body.error === "authorization_pending") continue;
    if (body.error === "slow_down") {
      interval += 5;
      continue;
    }
    throw new Error(`Sign-in failed: ${body.error ?? `HTTP ${tokenRes.status}`}`);
  }
  if (!accessToken) throw new Error("Sign-in expired before approval.");

  const keyRes = await req(`${consoleOrigin}/api/setup/key`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ kind: "standard" }),
  });
  const keyBody = (await keyRes.json().catch(() => ({}))) as { key?: string; error?: string };
  if (!keyRes.ok || !keyBody.key) {
    throw new Error(`Key creation failed: ${keyBody.error ?? `HTTP ${keyRes.status}`}`);
  }
  return keyBody.key;
}

async function runLogin(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write("\nBoundless ACP Setup\n");
    process.stdout.write("Press Enter to sign in through your browser, or paste an API key from\n");
    process.stdout.write(`${DEFAULT_CONSOLE_ORIGIN}/settings/api-keys\n\n`);

    const entered = (await rl.question("Boundless API key (leave blank for browser sign-in): ")).trim();
    const apiKey = entered || (await runBrowserSignIn(DEFAULT_CONSOLE_ORIGIN));

    const filterAnswer = (
      await rl.question("Default catalog [all / zdr / abliterated] (default: all): ")
    )
      .trim()
      .toLowerCase();
    const catalogFilter: BoundlessCatalogFilter = isCatalogFilter(filterAnswer) ? filterAnswer : "all";

    process.stdout.write("\nValidating API key against Boundless...\n");
    const endpoints = resolveEndpoints();
    const models = await fetchModels({ endpoints, apiKey });

    const storedInKeychain = await saveKeyToSystemStore(apiKey);
    if (storedInKeychain) {
      await saveStoredConfig({ catalogFilter });
      process.stdout.write("\nSaved API key to system credential store.\n");
    } else {
      const filePath = await saveStoredConfig({ apiKey, catalogFilter });
      process.stdout.write(`\nSaved credentials to ${filePath}\n`);
    }
    process.stdout.write(`Connected! ${models.length} models available (filter: "${catalogFilter}").\n`);
  } finally {
    rl.close();
  }
}

async function runLogout(): Promise<void> {
  const removed = await clearStoredConfig();
  if (removed) {
    process.stdout.write(`Removed saved boundless-acp config at ${getConfigFilePath()}\n`);
  } else {
    process.stdout.write("No saved boundless-acp config file found.\n");
  }
}

async function runStatus(flags: {
  readonly filter?: BoundlessCatalogFilter;
  readonly baseUrl?: string;
  readonly consoleUrl?: string;
}): Promise<void> {
  const config = await resolveConfig({
    cliFilter: flags.filter,
    cliBaseUrl: flags.baseUrl,
    cliConsoleUrl: flags.consoleUrl,
  });
  const endpoints = resolveEndpoints({
    baseUrl: config.baseUrl,
    consoleUrl: config.consoleUrl,
  });

  process.stdout.write(`boundless-acp v${AGENT_VERSION}\n`);
  process.stdout.write(`Config file:    ${getConfigFilePath()}\n`);
  process.stdout.write(`Auth source:    ${config.source}\n`);
  process.stdout.write(`Catalog filter: ${config.catalogFilter}\n`);
  process.stdout.write(`API endpoint:   ${endpoints.apiBaseUrl}\n`);

  if (!config.apiKey) {
    process.stdout.write("Status:         Not signed in (run `boundless-acp login` or set BOUNDLESS_API_KEY)\n");
    return;
  }

  const models = await fetchModels({ endpoints, apiKey: config.apiKey });
  process.stdout.write(`Models:         ${models.length}\n`);
  process.stdout.write("Status:         Connected\n");
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    printHelp();
    return;
  }
  if (flags.version) {
    process.stdout.write(`${AGENT_VERSION}\n`);
    return;
  }

  switch (flags.command) {
    case "login":
      await runLogin();
      return;
    case "logout":
      await runLogout();
      return;
    case "status":
      await runStatus(flags);
      return;
    case "serve": {
      const server = new BoundlessAcpServer({
        cliFilter: flags.filter,
        cliBaseUrl: flags.baseUrl,
        cliConsoleUrl: flags.consoleUrl,
        cliModel: flags.model,
        cliPinnedModels: flags.pinnedModels,
      });
      await server.run();
      return;
    }
    default:
      process.stderr.write(`Unknown command: ${flags.command}\n\n`);
      printHelp();
      process.exitCode = 1;
  }
}

void main().catch((err: unknown) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
