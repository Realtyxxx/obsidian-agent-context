# Agent Context

Copy Canvas groups, nodes, edges, images, and Markdown selections as structured context for AI agents.

## Features

### Markdown (Editor, Live Preview, and Reading View)

- Copies the selected excerpt inside a dynamic backtick `agent-context` fence with exact 1-based half-open line and column ranges (`Source: <path>:<line>:<col>-<endLine>:<endCol>`).
- Works in **Source / Live Preview** mode (direct CodeMirror range conversion, plus DOM selection fallback inside rendered widgets such as Callouts).
- Works in **Reading View** by mapping DOM selections back to exact Markdown source across whitespace folding, headings, links, wikilinks (`[[Note]]` and `[[target|alias]]`), inline formatting (`**bold**`, `*italic*`, `` `code` ``, `~~strike~~`, `==highlight==`), lists, task checkboxes, Callouts (including nested, bare, and fenced code blocks inside Callouts), and tab-separated Markdown tables.
- Opens a source-position disambiguation modal when a Reading View selection matches multiple places in the file.
- Copies the note path when no text is selected.
- Adds **Copy as Agent Context** to the editor context menu and to rendered Reading View / Callout / table widget context menus when text is selected.

```agent-context
Source: /path/to/vault/notes/example.md:12:1-14:25

Your selected Markdown source appears verbatim here.
```

### Canvas

- Copies selected Canvas groups (recursively expanded), text nodes, file nodes (with optional Markdown heading/block excerpts), links, connecting edges, and referenced image paths.
- Supports copying a single selected Canvas image directly to the clipboard.
- Adds context menu items on Canvas nodes, multi-node selections, and active node editors.

## Installation

### Manual

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest GitHub Release.
2. Place them in `<Vault>/.obsidian/plugins/agent-context/`.
3. Reload Obsidian and enable **Agent Context** in **Settings → Community plugins**.

### From Source

```bash
npm ci
npm run build
```

## Recommended Hotkey

This plugin intentionally does not register a hardcoded default hotkey so you can bind your preferred shortcut without conflicts.

Recommended binding for **Agent Context: Copy active selection**:

- **macOS**: `Cmd+Shift+C`
- **Windows / Linux**: `Ctrl+Shift+C`

Configure it in **Settings → Hotkeys**, search for `Agent Context`, and assign your shortcut.

## Settings

| Setting | Description | Default |
| --- | --- | --- |
| Path format | Output absolute path, vault-relative path, or both. | Both |
| Expand selected groups | Recursively include nodes inside selected Canvas groups. | Enabled |
| Include edges between selected nodes | Include connections and edge labels among selected nodes. | Enabled |
| Include Markdown note content | Embed referenced `.md` note content (or `#heading` / `#^block`). | Enabled |
| Max lines per embedded note | Truncate embedded Markdown notes (`0` = unlimited). | `300` |
| Include surrounding node text on text selection | Keep full node text below highlighted text selections in Canvas. | Enabled |
| Include quick image path list | Append a deduplicated list of referenced image paths. | Enabled |

## Why Desktop Only

Agent Context resolves absolute filesystem paths via the desktop vault adapter so local AI agents can open referenced notes and images directly, and uses Electron's `clipboard` / `nativeImage` APIs to copy Canvas images to the system clipboard.

## Development

```bash
npm run build
npm run lint
npm test
```

## License

[MIT](LICENSE)
