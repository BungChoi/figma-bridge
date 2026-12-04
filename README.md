# Figma Local Bridge (`figma-bridge`)

**Give Gemini CLI eyes on your Figma Desktop canvas — with zero paid Dev Mode seats, zero Personal Access Tokens, and zero cloud round-trips.**

`figma-bridge` is a self-hosted, local-only Model Context Protocol (MCP) bridge that connects **Gemini CLI** directly to **Figma Desktop** over localhost (`ws://localhost:38451`). Select any frame in normal Design mode, and Gemini CLI can read its Auto Layout, typography, colors, design tokens, and a rendered PNG/SVG screenshot in real time to write accurate frontend code.

---

## Why `figma-bridge`?

- **Works on Figma Free / Starter plans** — runs via a local Design plugin; **no Dev Mode** or paid seat required.
- **100% local & private** — the WebSocket hub binds strictly to `127.0.0.1`, and the Figma plugin sets `allowedDomains: ["none"]` so no design data ever leaves your machine.
- **Visual + structural fidelity** — pairs compact node trees (`layout`, `bounds`, `fills`, `strokes`, `effects`, `text`) with `PNG` / `SVG` exports so your AI agent both *reads* the specs and *sees* the UI.
- **Non-intrusive plugin UI** — minimize the bridge popup into a tiny corner bar (`–`) or send it completely to the background (`Hide` / **Run in Background**).
- **One-command setup & health checks** — `figma-bridge setup` safely merges `~/.gemini/settings.json` (creating a `.bak` backup) and `figma-bridge doctor` verifies your entire environment.

---

## How It Works

```mermaid
flowchart LR
  Gemini["Gemini CLI"] <-- "stdio (MCP JSON-RPC)" --> Server["@bungchoi/figma-bridge<br/>(MCP Server + WS Hub)"]
  Server <-- "ws://localhost:38451" --> UI["Figma Plugin UI<br/>(Compact / Background)"]
  UI <-- "postMessage" --> Sandbox["Figma Plugin Sandbox<br/>(Read-Only Inspector)"]
```

- **Clean `stdio`:** All server diagnostics go to `stderr` so `stdout` stays strictly reserved for MCP JSON-RPC.
- **Safe by default:** All 5 MVP tools are strictly read-only — your Figma file is never mutated.

---

## Available MCP Tools

| Tool | Purpose | Key Options |
| --- | --- | --- |
| `get_bridge_status` | Check plugin connection, active file name, page name, and selection summary | — |
| `get_selection` | Serialize the currently selected layers (layout, bounds, colors, typography, effects) | `depth` (default `4`), `includeHidden` |
| `get_node` | Inspect any specific node subtree by `nodeId` (e.g. `"12:34"`) | `nodeId`, `depth`, `includeHidden` |
| `export_node_image` | Export a node (or active selection) as a multimodal `PNG` image or raw `SVG` markup | `nodeId`, `format` (`PNG` \| `SVG`), `scale` (default `2`) |
| `get_local_tokens` | Extract local paint styles, text styles, effect styles, and Figma variables/collections | — |

---

## Quick Start

### Prerequisites

- **Node.js** `>= 20` and **npm** `>= 10`
- **Figma Desktop** app
- **Can edit** permission on the target Figma file *(Figma disables standard plugins on view-only files — if a file is view-only, duplicate it or copy the frames into your Drafts first)*

### Step 1 — Install & Run `setup`

Choose **one** of the installation methods below:

#### Option A: Homebrew (macOS)

```bash
brew tap bungchoi/figma-bridge
brew install figma-bridge
figma-bridge setup
```

#### Option B: npm (global)

```bash
npm install -g @bungchoi/figma-bridge
figma-bridge setup
```

#### Option C: Clone & Build from Source

```bash
git clone https://github.com/BungChoi/figma-bridge.git
cd figma-bridge
npm install
npm run typecheck && npm run build && npm test
node packages/mcp-server/dist/index.js setup
```

> **What `figma-bridge setup` does:**
> 1. Merges `"figma-bridge"` into `~/.gemini/settings.json` without overwriting your other MCP servers (and creates `settings.json.bak` if a file already exists).
> 2. Checks for **Figma Desktop** on macOS (and optionally offers `brew install --cask figma` if missing).
> 3. Verifies the bundled Figma plugin files and copies the `manifest.json` path to your clipboard (`pbcopy`).

### Step 2 — Import & Start the Plugin in Figma Desktop

1. Open **Figma Desktop** on a file where you have **Can edit** access.
2. Go to **Plugins -> Development -> Import plugin from manifest...**
3. Paste/select the `manifest.json` path printed by `figma-bridge setup` (from source: `<repo-root>/packages/figma-plugin/manifest.json`).
4. Launch **Plugins -> Development -> Figma Local Bridge -> Open Bridge UI** *(or **Run in Background (No Popup)** to connect without a floating window)*.
5. Confirm the status shows **Connected** (`ws://localhost:38451`). You can click **`–`** to shrink it into a compact bar or **`Hide`** to move it into the background.

> **Keep the plugin active while using Gemini CLI:** Clicking `X` on the popup (or **Cancel** on Figma's bottom background pill) terminates the plugin sandbox and closes the WebSocket. If you close it by mistake on macOS, relaunch it instantly with **`Option + Cmd + P`** (*Run last plugin*).

### Step 3 — Verify & Start Slicing

Run a quick health check:

```bash
figma-bridge doctor
```

Then start a new `gemini` session, run `/mcp` to confirm `figma-bridge` is green with all 5 tools, select a frame on your Figma canvas, and try prompts like:

> *"Check `get_bridge_status`, then inspect my current selection with `get_selection` and `export_node_image` and build this component in React + Tailwind."*

> *"Call `get_local_tokens` and map the Figma color and text styles into CSS custom properties."*

> *"Export the selected icon as `SVG` using `export_node_image`."*

*(Tip: to query a layer with `get_node` without selecting it first, right-click it in Figma -> **Copy/Paste as -> Copy link to selection** (`Cmd/Ctrl + L`), take `?node-id=12-34`, and replace `-` with `:` -> `"12:34"`.)*

---

<details>
<summary><strong>Manual Gemini CLI Configuration (<code>~/.gemini/settings.json</code>) & Custom Port</strong></summary>

If you prefer editing `~/.gemini/settings.json` manually (or need a custom port via `FIGMA_BRIDGE_PORT`):

```json
{
  "mcpServers": {
    "figma-bridge": {
      "command": "node",
      "args": [
        "/absolute/path/to/figma-bridge/packages/mcp-server/dist/index.js"
      ],
      "env": {
        "FIGMA_BRIDGE_PORT": "38451"
      }
    }
  }
}
```

If you change the port from `38451`, also update `devAllowedDomains` in `packages/figma-plugin/manifest.json` (`ws://localhost:<PORT>`) and re-import the manifest in Figma Desktop.

</details>

<details>
<summary><strong>CLI Reference (<code>setup</code> & <code>doctor</code>)</strong></summary>

```text
figma-bridge                 Start the MCP stdio server and WebSocket hub (default)
figma-bridge setup           Configure ~/.gemini/settings.json, check Figma, locate manifest.json
  -y, --yes                  Accept prompts non-interactively
  --port <number>            Configure a custom FIGMA_BRIDGE_PORT (default: 38451)
  --skip-figma-check         Skip Figma Desktop / Homebrew Cask check
  --settings <path>          Override Gemini CLI settings.json path
figma-bridge doctor          Verify Node.js, Gemini config, plugin bundle, port, and Figma Desktop
  --port <number>            Port to probe
  --settings <path>          Override Gemini CLI settings.json path
  --json                     Output diagnostics as JSON
```

</details>

<details>
<summary><strong>Workspace Layout & Release Packaging</strong></summary>

- `packages/shared` (`@figma-bridge/shared`) — Shared WebSocket protocol envelopes and DTO types.
- `packages/mcp-server` (`@bungchoi/figma-bridge`) — Distributable MCP stdio server, WebSocket hub, and `figma-bridge` CLI (`setup`, `doctor`) with bundled plugin assets (`assets/figma-plugin/`).
- `packages/figma-plugin` (`@figma-bridge/figma-plugin`) — Figma Desktop development plugin (`manifest.json`, QuickJS sandbox `code.ts`, inline `ui.html`).
- `packaging/homebrew` — Homebrew formula template and tap guide (`BungChoi/homebrew-figma-bridge`).

Build a release tarball (`.tgz`), `SHA256SUMS.txt`, and rendered Homebrew formula under `release/`:

```bash
npm run package:release
```

</details>

---

## Troubleshooting

- **`Figma Local Bridge` is missing under `Plugins -> Development`:** Run **Import plugin from manifest...** first and select `manifest.json`.
- **`Plugins -> Development` is disabled:** You only have view-only access on that file. Duplicate the file (or copy frames) into your Drafts for `Can edit` access.
- **`PLUGIN_NOT_CONNECTED` from MCP tools:** Ensure **Figma Local Bridge** is running in the active Figma tab and shows **Connected**. Switching to another Figma file tab requires launching the plugin in that tab.
- **`PORT_IN_USE` (`EADDRINUSE`) on port `38451`:** Each Gemini CLI session runs its own MCP server process on `38451`. Close extra Gemini CLI sessions using the same port, or configure a different `FIGMA_BRIDGE_PORT`.
- **Manifest validation error on `devAllowedDomains`:** Figma rejects IP literals such as `127.0.0.1` in `manifest.json`; always use `ws://localhost:<PORT>`.
