# boundless-acp

An **ACP (Agent Client Protocol)** coding agent for [Boundless Inference](https://inference.boundless.network) — use all Boundless models directly inside the **official T3 Code Desktop, Web, iOS, and Android apps** (or any ACP-compatible client like Zed) — no fork or patches required.

## Features

- **Live account model catalog**: Merges `GET /v1/models` with `GET /api/catalog` for friendly names, 1M+ context windows, per-model `reasoning_effort` levels, vision & tool calling, ZDR retention badges, and cached-input pricing.
- **Zero-friction credential discovery**: Automatically reads `BOUNDLESS_API_KEY` from environment, `~/.config/boundless-acp/config.json`, `~/.config/boundless/credentials.json` / `api-key`, or your OS credential store (**macOS Keychain** `service: boundless` / **Linux Secret Service**), so it works seamlessly alongside `curl -fsSL https://boundless.md/install | sh`.
- **Browser sign-in & API key login**: Click **Sign in** in T3 Code (or run `boundless-acp login`) to sign in through your browser via Boundless OAuth device flow or paste an API key.
- **Catalog filters**: Switch between `All models`, `ZDR only`, and `Uncensored / Cyber` directly in T3 Code's composer.
- **Native coding tools & T3 permission modes**: `read_file`, `write_file`, `edit_file` (with inline diffs), `list_dir`, `glob`, `grep`, and `run_command` gated by ACP `session/request_permission` (honors Supervised, Auto-accept edits, and Full access modes).
- **MCP support**: Automatically connects to HTTP MCP servers passed by the ACP client (including T3 Code's built-in MCP server).
- **Built-in slash commands**:
  - `/status` — Show auth source, active model, retention policy, and estimated session cost.
  - `/models [query]` — Search live models by name, provider, `zdr`, or `abliterated`.
  - `/compact` — Summarize earlier turns to free context window.
- **Zero runtime dependencies**: Pure Node.js (>= 20) + TypeScript.

---

## Quick Start in Official T3 Code

### 1. Install `boundless-acp` globally (or run via `npx`)

```bash
npm install -g github:ramyodev/boundless-acp
```

Or run directly from a local clone:

```bash
git clone https://github.com/ramyodev/boundless-acp.git
cd boundless-acp
npm install
npm run build
npm link
```

### 2. Add to T3 Code

1. Open **T3 Code** → **Settings → Providers → Add provider → Show more → Local ACP command**.
2. Set:
   - **Display name**: `Boundless`
   - **Executable**: `boundless-acp` *(or `npx` with arguments `-y` and `github:ramyodev/boundless-acp`)*
   - **Arguments** *(optional)*: `--filter` and `zdr` (if you want to default to Zero Data Retention models)
3. **Authenticate** (pick any option):
   - **Option A (Sign in button)**: Click **Sign in** on the Boundless provider card in T3 Code — press Enter to sign in through your browser (saves to macOS Keychain / Linux Secret Service) or paste an API key from [inference.boundless.network/settings/api-keys](https://inference.boundless.network/settings/api-keys).
   - **Option B (Existing Boundless CLI setup)**: If you already ran `curl -fsSL https://boundless.md/install | sh`, `boundless-acp` picks up your Keychain / `~/.config/boundless` key automatically.
   - **Option C (Environment variable)**: Set `BOUNDLESS_API_KEY` under the provider's **Environment** settings in T3 Code (also useful for shared Team keys or teams with console 2FA enabled).

---

## Team Onboarding

1. Invite teammates on [Boundless Members](https://inference.boundless.network/settings/members) (or enable domain auto-join) so everyone shares team credits and model access with per-member attribution — or create a spend-capped Team key at [API Keys](https://inference.boundless.network/settings/api-keys).
2. Have each teammate add `boundless-acp` in T3 Code using the steps above (`npx -y github:ramyodev/boundless-acp` or `npm install -g github:ramyodev/boundless-acp`) and sign in.

---

## CLI Usage

```bash
# Interactive setup (browser OAuth sign-in or API key paste)
boundless-acp login

# Check active credentials and live model count
boundless-acp status

# Remove saved boundless-acp config file
boundless-acp logout

# Start ACP stdio server (used by T3 Code / ACP clients)
boundless-acp [--filter all|zdr|abliterated] [--base-url <url>] [--model <id>] [--pin <id>]
```

### Environment Variables

| Variable | Description |
| --- | --- |
| `BOUNDLESS_API_KEY` | Boundless API key (optional if stored in macOS Keychain, Linux Secret Service, or `~/.config/boundless*`) |
| `BOUNDLESS_CATALOG_FILTER` | `all` (default), `zdr`, or `abliterated` |
| `BOUNDLESS_BASE_URL` | Optional custom gateway base URL (default: `https://api.inference.boundless.network/v1`) |
| `BOUNDLESS_CONSOLE` | Optional custom console origin (default: `https://inference.boundless.network`) |
| `BOUNDLESS_DEFAULT_MODEL` | Optional default model ID (e.g. `deepseek/deepseek-v4.1-flash-1214`) |
| `BOUNDLESS_PINNED_MODELS` | Optional comma-separated model IDs to pin at the top of the model picker |
| `BOUNDLESS_ACP_CONFIG_DIR` | Override config & session storage directory (default: `~/.config/boundless-acp`) |

## License

MIT
