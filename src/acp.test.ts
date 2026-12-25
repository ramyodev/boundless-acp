import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { BoundlessAcpServer } from "./acp.js";

interface MockRequestRecord {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

async function startMockBoundlessServer(handlers: {
  readonly onChat?: (body: Record<string, unknown>, callIndex: number, res: http.ServerResponse) => void;
}) {
  const requests: Array<MockRequestRecord> = [];
  let chatCalls = 0;

  const server = http.createServer(async (req, res) => {
    const chunks: Array<Buffer> = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let parsedBody: unknown = undefined;
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = rawBody;
      }
    }
    const url = req.url ?? "/";
    requests.push({ method: req.method ?? "GET", url, body: parsedBody });

    if (url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              id: "deepseek/deepseek-v4.1-flash-1214",
              owned_by: "DeepSeek",
              data_retention: "zdr",
              context_length: 1048576,
              reasoning: {
                always_reasons: false,
                parameter: "reasoning_effort",
                values: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
              },
              pricing: { input: 0.098, output: 0.29 },
            },
            {
              id: "glm-5.3",
              owned_by: "Z.ai",
              data_retention: "zdr",
              context_length: 1048576,
              pricing: { input: 0.393, output: 1.236 },
            },
            {
              id: "z-ai/glm-5.3",
              owned_by: "Z.ai",
              data_retention: "zdr",
              context_length: 1048576,
              reasoning: {
                always_reasons: true,
                parameter: "reasoning_effort",
                values: ["minimal", "low", "medium", "high", "xhigh", "max"],
              },
              pricing: { input: 0.393, output: 1.236 },
            },
            {
              id: "boundless/kimi-k3.1-pro-abliterated",
              owned_by: "Moonshot AI",
              data_retention: "zdr",
              context_length: 1048576,
              reasoning: {
                always_reasons: false,
                parameter: "reasoning_effort",
                values: ["none", "low", "medium", "high"],
              },
              pricing: { input: 2.19, output: 8.76 },
            },
            {
              id: "anthropic/claude-opus-5.6",
              owned_by: "Anthropic",
              data_retention: "non-zdr",
              context_length: 1000000,
              reasoning: {
                always_reasons: true,
                parameter: "reasoning_effort",
                values: ["minimal", "low", "medium", "high", "xhigh", "max"],
              },
              pricing: { input: 4, output: 20 },
            },
            {
              id: "convaiinnovations/laya",
              owned_by: "ConvAI Innovations",
              data_retention: "zdr",
              context_length: 8192,
            },
          ],
        }),
      );
      return;
    }

    if (url === "/api/catalog") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              id: "deepseek/deepseek-v4.1-flash-1214",
              name: "DeepSeek V4.1 Flash 1214",
              contextTokens: 1048576,
              inputPerMillionTokens: 0.098,
              cachedInputPerMillionTokens: 0.002,
              outputPerMillionTokens: 0.29,
              dataRetention: "zdr",
              supports: ["text", "reasoning", "tool-use", "image input", "vision"],
              bestFor: "Fast coding agents",
            },
            {
              id: "z-ai/glm-5.3",
              name: "GLM-5.3",
              contextTokens: 1048576,
              inputPerMillionTokens: 0.393,
              cachedInputPerMillionTokens: 0.073,
              outputPerMillionTokens: 1.236,
              dataRetention: "zdr",
              supports: ["text", "reasoning", "tool-use"],
            },
            {
              id: "boundless/kimi-k3.1-pro-abliterated",
              name: "Kimi K3.1 Pro Abliterated",
              contextTokens: 1048576,
              inputPerMillionTokens: 2.19,
              cachedInputPerMillionTokens: 0.219,
              outputPerMillionTokens: 8.76,
              dataRetention: "zdr",
              access: "apply",
              supports: ["text", "reasoning", "tool-use", "vision", "abliterated"],
            },
            {
              id: "anthropic/claude-opus-5.6",
              name: "Claude Opus 5.6",
              contextTokens: 1000000,
              inputPerMillionTokens: 4,
              cachedInputPerMillionTokens: 0.2,
              outputPerMillionTokens: 20,
              dataRetention: "non-zdr",
              supports: ["text", "reasoning", "tool-use", "vision"],
            },
          ],
        }),
      );
      return;
    }

    if (url === "/v1/chat/completions") {
      const idx = chatCalls++;
      if (handlers.onChat) {
        handlers.onChat((parsedBody ?? {}) as Record<string, unknown>, idx, res);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Checking..." } }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello from Boundless!" } }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 25,
            total_tokens: 125,
            prompt_tokens_details: { cached_tokens: 50 },
            completion_tokens_details: { reasoning_tokens: 10 },
          },
        })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

class AcpTestHarness {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly server: BoundlessAcpServer;
  readonly notifications: Array<Record<string, unknown>> = [];
  private readonly responses = new Map<number, (msg: Record<string, unknown>) => void>();
  private nextId = 1;
  private permissionHandler?: (params: Record<string, unknown>) => Record<string, unknown>;
  private buffer = "";

  constructor(
    options: { readonly env: NodeJS.ProcessEnv },
    onPermission?: (params: Record<string, unknown>) => Record<string, unknown>,
  ) {
    this.permissionHandler = onPermission;
    this.server = new BoundlessAcpServer({
      stdin: this.stdin,
      stdout: this.stdout,
      env: options.env,
    });
    this.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      const lines = this.buffer.split("\n");
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as Record<string, unknown>;
        if (typeof msg["method"] === "string" && msg["id"] !== undefined) {
          const result = this.permissionHandler
            ? this.permissionHandler((msg["params"] ?? {}) as Record<string, unknown>)
            : { outcome: { outcome: "selected", optionId: "allow_once" } };
          this.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg["id"], result })}\n`);
        } else if (typeof msg["method"] === "string") {
          this.notifications.push(msg);
        } else if (typeof msg["id"] === "number") {
          const resolve = this.responses.get(msg["id"]);
          if (resolve) {
            this.responses.delete(msg["id"]);
            resolve(msg);
          }
        }
      }
    });
    void this.server.run();
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.responses.set(id, resolve);
      this.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  close(): void {
    this.stdin.end();
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("BoundlessAcpServer", () => {
  it("initializes, requires auth when no key is configured, deduplicates aliases, and streams responses", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "boundless-acp-test-"));
    const mock = await startMockBoundlessServer({});
    cleanups.push(async () => {
      await mock.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    const unauth = new AcpTestHarness({
      env: {
        BOUNDLESS_ACP_CONFIG_DIR: tmpDir,
        XDG_CONFIG_HOME: tmpDir,
        BOUNDLESS_ACP_DISABLE_KEYCHAIN: "1",
        BOUNDLESS_BASE_URL: mock.baseUrl,
        BOUNDLESS_CONSOLE: mock.baseUrl,
      },
    });
    const initResp = await unauth.request("initialize", { protocolVersion: 1 });
    const initResult = initResp["result"] as Record<string, unknown>;
    expect(initResult["protocolVersion"]).toBe(1);
    expect((initResult["authMethods"] as Array<Record<string, unknown>>)[0]?.["type"]).toBe("terminal");

    const noKeySession = await unauth.request("session/new", { cwd: tmpDir, mcpServers: [] });
    expect((noKeySession["error"] as Record<string, unknown>)?.["code"]).toBe(-32000);
    unauth.close();

    const authed = new AcpTestHarness({
      env: {
        BOUNDLESS_ACP_CONFIG_DIR: tmpDir,
        XDG_CONFIG_HOME: tmpDir,
        BOUNDLESS_ACP_DISABLE_KEYCHAIN: "1",
        BOUNDLESS_BASE_URL: mock.baseUrl,
        BOUNDLESS_CONSOLE: mock.baseUrl,
        BOUNDLESS_API_KEY: "bl-test-key",
      },
    });
    await authed.request("initialize", { protocolVersion: 1 });
    const sessionResp = await authed.request("session/new", { cwd: tmpDir, mcpServers: [] });
    const sessionResult = sessionResp["result"] as Record<string, unknown>;
    const sessionId = sessionResult["sessionId"] as string;
    expect(sessionId).toMatch(/^bl_/);

    const models = sessionResult["models"] as {
      currentModelId: string;
      availableModels: Array<{ modelId: string; name: string; _meta?: Record<string, unknown> }>;
    };
    expect(models.currentModelId).toBe("deepseek/deepseek-v4.1-flash-1214");
    // Bare alias "glm-5.3" and non-agent "convaiinnovations/laya" should both be excluded.
    expect(models.availableModels.map((m) => m.modelId)).toEqual([
      "deepseek/deepseek-v4.1-flash-1214",
      "z-ai/glm-5.3",
      "boundless/kimi-k3.1-pro-abliterated",
      "anthropic/claude-opus-5.6",
    ]);
    expect(models.availableModels[0]?.name).toBe("DeepSeek V4.1 Flash 1214");
    expect(models.availableModels[0]?._meta?.["supportsReasoningEffort"]).toBe(true);
    expect(models.availableModels[0]?._meta?.["supportsVision"]).toBe(true);

    // Change reasoning effort and send prompt
    await authed.request("session/set_config_option", {
      sessionId,
      configId: "reasoning_effort",
      value: "high",
    });
    const promptResp = await authed.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "Hi" }],
    });
    expect((promptResp["result"] as Record<string, unknown>)["stopReason"]).toBe("end_turn");

    const chatReq = mock.requests.find((r) => r.url === "/v1/chat/completions");
    expect((chatReq?.body as Record<string, unknown>)["model"]).toBe("deepseek/deepseek-v4.1-flash-1214");
    expect((chatReq?.body as Record<string, unknown>)["reasoning_effort"]).toBe("high");

    const updates = authed.notifications
      .filter((n) => n["method"] === "session/update")
      .map((n) => (n["params"] as Record<string, unknown>)["update"] as Record<string, unknown>);
    expect(updates.some((u) => u["sessionUpdate"] === "agent_thought_chunk")).toBe(true);
    expect(updates.some((u) => u["sessionUpdate"] === "agent_message_chunk")).toBe(true);
    expect(updates.some((u) => u["sessionUpdate"] === "usage_update")).toBe(true);

    // Filter to ZDR only -> excludes non-zdr anthropic/claude-opus-5.6
    const zdrResp = await authed.request("session/set_config_option", {
      sessionId,
      configId: "catalog_filter",
      value: "zdr",
    });
    const zdrOptions = (zdrResp["result"] as Record<string, unknown>)["configOptions"] as Array<{
      id: string;
      options: Array<{ value: string }>;
    }>;
    const zdrModelIds = zdrOptions.find((o) => o.id === "model")?.options.map((o) => o.value);
    expect(zdrModelIds).not.toContain("anthropic/claude-opus-5.6");
    expect(zdrModelIds).toHaveLength(3);

    // Filter to abliterated
    const ablResp = await authed.request("session/set_config_option", {
      sessionId,
      configId: "catalog_filter",
      value: "abliterated",
    });
    const ablOptions = (ablResp["result"] as Record<string, unknown>)["configOptions"] as Array<{
      id: string;
      options: Array<{ value: string }>;
    }>;
    expect(ablOptions.find((o) => o.id === "model")?.options.map((o) => o.value)).toEqual([
      "boundless/kimi-k3.1-pro-abliterated",
    ]);

    // Test /status and /models slash commands
    const statusResp = await authed.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "/status" }],
    });
    expect((statusResp["result"] as Record<string, unknown>)["stopReason"]).toBe("end_turn");

    authed.close();
  });

  it("executes workspace tools with ACP permission roundtrip and diff content", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "boundless-acp-tools-"));
    const mock = await startMockBoundlessServer({
      onChat: (_body, callIndex, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        if (callIndex === 0) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_write_1",
                        function: {
                          name: "write_file",
                          arguments: JSON.stringify({ path: "hello.txt", content: "hello boundless\n" }),
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Created hello.txt." } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
      },
    });
    cleanups.push(async () => {
      await mock.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    const permissionRequests: Array<Record<string, unknown>> = [];
    const harness = new AcpTestHarness(
      {
        env: {
          BOUNDLESS_ACP_CONFIG_DIR: tmpDir,
          XDG_CONFIG_HOME: tmpDir,
          BOUNDLESS_ACP_DISABLE_KEYCHAIN: "1",
          BOUNDLESS_BASE_URL: mock.baseUrl,
          BOUNDLESS_CONSOLE: mock.baseUrl,
          BOUNDLESS_API_KEY: "bl-test-key",
        },
      },
      (params) => {
        permissionRequests.push(params);
        return { outcome: { outcome: "selected", optionId: "allow_once" } };
      },
    );

    await harness.request("initialize", { protocolVersion: 1 });
    const sessionResp = await harness.request("session/new", { cwd: tmpDir, mcpServers: [] });
    const sessionId = (sessionResp["result"] as Record<string, unknown>)["sessionId"] as string;

    const promptResp = await harness.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "Create hello.txt" }],
    });
    expect((promptResp["result"] as Record<string, unknown>)["stopReason"]).toBe("end_turn");
    expect(permissionRequests).toHaveLength(1);
    expect(await fs.readFile(path.join(tmpDir, "hello.txt"), "utf8")).toBe("hello boundless\n");

    const diffUpdates = harness.notifications
      .filter((n) => n["method"] === "session/update")
      .map((n) => (n["params"] as Record<string, unknown>)["update"] as Record<string, unknown>)
      .filter((u) => u["sessionUpdate"] === "tool_call_update" && u["status"] === "completed");
    expect(diffUpdates.length).toBeGreaterThan(0);

    harness.close();
  });
});
