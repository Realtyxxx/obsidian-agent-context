'use strict';

const path = require('path');
const {
  Plugin,
  PluginSettingTab,
  Setting,
  Notice,
  ItemView,
  MarkdownView,
  Menu,
  SuggestModal,
  TFile,
} = require('obsidian');

const IMAGE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'tiff', 'ico',
]);

const DEFAULT_SETTINGS = {
  pathFormat: 'both', // 'absolute' | 'vaultRelative' | 'both'
  expandGroups: true,
  includeEdges: true,
  includeNoteContent: true,
  maxNoteLines: 300, // 0 = unlimited
  includeSurroundingTextOnSelection: true,
  includeQuickImageList: true,
};

function isImageExtension(ext) {
  return typeof ext === 'string' && IMAGE_EXTENSIONS.has(ext.toLowerCase());
}

function isNodeInsideGroup(node, group) {
  if (!node || !group || node.id === group.id) return false;
  const nx = node.x ?? 0;
  const ny = node.y ?? 0;
  const nw = node.width ?? 0;
  const nh = node.height ?? 0;
  const gx = group.x ?? 0;
  const gy = group.y ?? 0;
  const gw = group.width ?? 0;
  const gh = group.height ?? 0;

  const cx = nx + nw / 2;
  const cy = ny + nh / 2;
  if (cx >= gx && cx <= gx + gw && cy >= gy && cy <= gy + gh) {
    return true;
  }

  const ix1 = Math.max(nx, gx);
  const iy1 = Math.max(ny, gy);
  const ix2 = Math.min(nx + nw, gx + gw);
  const iy2 = Math.min(ny + nh, gy + gh);
  if (ix2 <= ix1 || iy2 <= iy1) return false;

  const nodeArea = Math.max(1, nw * nh);
  const overlapArea = (ix2 - ix1) * (iy2 - iy1);
  return overlapArea / nodeArea >= 0.5;
}

function normalizeNode(node) {
  const data = typeof node.getData === 'function'
    ? node.getData()
    : (node.unknownData || {});
  const id = node.id || data.id || '';
  const type = data.type || (node.file ? 'file' : node.url ? 'link' : node.label !== undefined ? 'group' : 'text');
  const liveText = node.child && node.child.editor && typeof node.child.editor.getValue === 'function'
    ? node.child.editor.getValue()
    : (typeof node.text === 'string' ? node.text : (data.text || ''));
  const filePath = node.file instanceof TFile
    ? node.file.path
    : (typeof node.file === 'string' ? node.file : (data.file || ''));

  return {
    raw: node,
    id,
    type,
    x: node.x ?? data.x ?? 0,
    y: node.y ?? data.y ?? 0,
    width: node.width ?? data.width ?? 0,
    height: node.height ?? data.height ?? 0,
    color: data.color || node.color || '',
    label: typeof node.label === 'string' ? node.label : (data.label || ''),
    text: liveText,
    filePath,
    fileObj: node.file instanceof TFile ? node.file : null,
    subpath: node.subpath || data.subpath || '',
    url: node.url || data.url || '',
  };
}

function summarizeNodeTitle(n) {
  if (n.type === 'group') return n.label ? `Group: ${n.label}` : `Group (${n.id})`;
  if (n.type === 'file') {
    const base = n.filePath ? path.posix.basename(n.filePath) : n.id;
    return n.subpath ? `${base}${n.subpath}` : base;
  }
  if (n.type === 'link') return n.url || `Link (${n.id})`;
  const firstLine = (n.text || '').split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  const cleaned = firstLine.replace(/^#+\s*/, '').trim();
  if (!cleaned) return `Text (${n.id})`;
  return cleaned.length > 48 ? `${cleaned.slice(0, 48)}...` : cleaned;
}

function extractImageLinksFromMarkdown(markdown) {
  if (!markdown) return [];
  const results = [];
  const seen = new Set();

  // ![[path/to/image.png|alias]] or ![[image.png]]
  const wikiRe = /!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
  let m;
  while ((m = wikiRe.exec(markdown)) !== null) {
    const target = m[1].trim();
    if (target && !seen.has(target)) {
      seen.add(target);
      results.push(target);
    }
  }

  // ![alt](path/to/image.png)
  const mdRe = /!\[[^\]]*\]\(([^)]+)\)/g;
  while ((m = mdRe.exec(markdown)) !== null) {
    let target = m[1].trim();
    if (target.startsWith('<') && target.endsWith('>')) {
      target = target.slice(1, -1).trim();
    } else {
      target = target.split(/\s+/)[0];
    }
    if (!target || /^https?:\/\//i.test(target) || /^data:/i.test(target)) continue;
    try {
      target = decodeURIComponent(target);
    } catch (_) {
      // keep raw
    }
    const ext = path.posix.extname(target).replace(/^\./, '');
    if (isImageExtension(ext) && !seen.has(target)) {
      seen.add(target);
      results.push(target);
    }
  }

  return results;
}

const MAX_CONTEXT_MATCHES = 30;

const INLINE_MARK_PATTERNS = [
  /(\*+)([^*]+?)\1/g,
  /(_+)([^_]+?)\1/g,
  /(~~)([^~]+?)\1/g,
  /(==)([^=]+?)\1/g,
  /(`+)([^`]+?)\1/g,
];

function countCodePoints(str, start = 0, end = str.length) {
  let count = 0;
  for (let i = start; i < end; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      }
    }
    count++;
  }
  return count;
}

function truncateCodePoints(str, maxCodePoints) {
  let count = 0;
  let i = 0;
  while (i < str.length) {
    if (count === maxCodePoints) {
      return `${str.slice(0, i)}\u2026`;
    }
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      }
    }
    i++;
    count++;
  }
  return str;
}

function readLine(source, first) {
  let eol = first;
  while (eol < source.length) {
    const code = source.charCodeAt(eol);
    if (code === 10 || code === 13) break;
    eol++;
  }
  if (eol >= source.length) {
    return { line: source.slice(first), next: source.length };
  }
  let next = eol + 1;
  if (source.charCodeAt(eol) === 13 && source.charCodeAt(next) === 10) {
    next++;
  }
  return { line: source.slice(first, eol), next };
}

function bodyStart(source) {
  const first = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const opening = readLine(source, first);
  if (!/^---[ \t]*$/.test(opening.line)) {
    return 0;
  }
  let cursor = opening.next;
  while (cursor < source.length) {
    const curr = readLine(source, cursor);
    cursor = curr.next;
    if (/^(?:---|\.\.\.)[ \t]*$/.test(curr.line)) {
      return cursor;
    }
  }
  return 0;
}

function fenceMarker(line) {
  const m = line.match(/^ ? ? ?(```+|~~~+)(.*)$/);
  if (!m) return null;
  return { marks: m[1], rest: m[2] };
}

function listPrefixEnd(line) {
  const m = line.match(/^ ? ? ?(?:[-+*]|\d+[.)]) +/);
  return m ? m[0].length : -1;
}

function* blockLines(source, start = 0) {
  let cursor = start;
  let fence = null;
  let quoteDepth = 0;
  let listIndent = '';

  while (cursor < source.length) {
    const first = cursor;
    const { line, next } = readLine(source, cursor);
    cursor = next;

    let content = line;
    let depth = 0;
    while (!fence || depth < quoteDepth) {
      const qm = content.match(/^ ? ? ?>[ \t]?/);
      if (!qm) break;
      depth++;
      content = content.slice(qm[0].length);
    }
    const quotePrefixLen = line.length - content.length;

    if (
      fence &&
      (depth < quoteDepth ||
        (listIndent !== '' &&
          !/^[ \t]*$/.test(content) &&
          !content.startsWith(listIndent)))
    ) {
      fence = null;
    }

    if (fence) {
      const fm = fenceMarker(content.slice(listIndent.length));
      if (
        depth === quoteDepth &&
        fm &&
        fm.marks.length >= fence.length &&
        fm.marks[0] === fence[0] &&
        /^[ \t]*$/.test(fm.rest)
      ) {
        fence = null;
      }
      yield { first, after: cursor, line, fenced: true, quotePrefixLen };
      continue;
    }

    const offset = listPrefixEnd(content);
    const fm = fenceMarker(offset >= 0 ? content.slice(offset) : content);
    if (fm && (fm.marks[0] === '~' || !fm.rest.includes('`'))) {
      fence = fm.marks;
      quoteDepth = depth;
      listIndent = offset >= 0 ? ' '.repeat(offset) : '';
      yield { first, after: cursor, line, fenced: true, quotePrefixLen };
      continue;
    }

    yield { first, after: cursor, line, fenced: false, quotePrefixLen };
  }
}

function markupGaps(source, first) {
  const gaps = [];
  const lineGaps = (lineFirst, line) => {
    const skip = (a, b) => {
      if (a < b) {
        gaps.push([lineFirst + a, lineFirst + b, false]);
      }
    };
    const wrap = (a, start, stop, b) => {
      skip(a, start);
      skip(stop, b);
    };

    let content = 0;
    while (true) {
      const qm = line.slice(content).match(/^ ? ? ?>[ \t]?/);
      if (!qm) break;
      content += qm[0].length;
    }

    const hm = line.slice(content).match(/^ ? ? ?#+[ \t]+/);
    if (hm) {
      const headingStart = content + hm[0].length;
      const tail = line.slice(headingStart).match(/[ \t]+#+[ \t]*$/);
      const closing = tail ? line.length - tail[0].length : line.length;
      wrap(content, headingStart, closing, line.length);
    }

    if (content > 0) {
      skip(0, content);
      const afterQuote = line.slice(content);
      const cm = afterQuote.match(/^\[![\w-]+\][+-]?[ \t]+/);
      if (cm) {
        skip(content, content + cm[0].length);
      } else {
        const bareCm = afterQuote.match(/^(\[!([\w-]+)\][+-]?)[ \t]*$/);
        if (bareCm) {
          const typeLen = bareCm[2].length;
          skip(content, content + 2);
          skip(content + 2 + typeLen, line.length);
        }
      }
    }

    const listMatch = line.slice(content).match(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+(?:\[[^\]]\][ \t]+)?/);
    if (listMatch) {
      skip(content, content + listMatch[0].length);
    }

    const wikiAliasRe = /(\[\[[^\]]*?\|[ \t]*)([^\]]*?)([ \t]*\]\])/g;
    let m;
    while ((m = wikiAliasRe.exec(line)) !== null) {
      const a = m.index;
      const labelStart = a + m[1].length;
      const labelEnd = labelStart + m[2].length;
      const b = a + m[0].length;
      wrap(a, labelStart, labelEnd, b);
    }

    const wikiPlainRe = /(!?)\[\[([^\]]*?)\]\]/g;
    while ((m = wikiPlainRe.exec(line)) !== null) {
      if (m[1] === '!' || m[2].includes('|')) continue;
      const a = m.index;
      const targetStart = a + 2;
      const targetEnd = targetStart + m[2].length;
      const b = a + m[0].length;
      wrap(a, targetStart, targetEnd, b);
    }

    const mdLinkRe = /(\[)([^\]]*?)(\]\([^)]*\))/g;
    while ((m = mdLinkRe.exec(line)) !== null) {
      const a = m.index;
      const labelStart = a + m[1].length;
      const labelEnd = labelStart + m[2].length;
      const b = a + m[0].length;
      wrap(a, labelStart, labelEnd, b);
    }

    for (const pattern of INLINE_MARK_PATTERNS) {
      pattern.lastIndex = 0;
      while ((m = pattern.exec(line)) !== null) {
        const a = m.index;
        const mark = m[1];
        const inner = m[2];
        const close = a + mark.length + inner.length;
        const b = a + m[0].length;
        if (inner !== '' && (mark[0] === '`' || (!/^\s/.test(inner) && !/\s$/.test(inner)))) {
          wrap(a, a + mark.length, close, b);
        }
      }
    }

    const escRe = /\\[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g;
    while ((m = escRe.exec(line)) !== null) {
      const at = m.index;
      wrap(at, at + 1, at + 2, at + 2);
    }
  };

  for (const { first: at, line, fenced, quotePrefixLen } of blockLines(source, first)) {
    if (fenced) {
      if (quotePrefixLen > 0) {
        gaps.push([at, at + quotePrefixLen, false]);
      }
    } else {
      lineGaps(at, line);
    }
  }
  gaps.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  return gaps;
}

function tableGaps(source, first, gaps) {
  const isPadding = (code) => code === 32 || code === 9;
  const cells = (at, row) => {
    let cursor = 0;
    while (true) {
      const bar = row.indexOf('|', cursor);
      if (bar === -1) return;
      let before = bar - 1;
      while (before >= 0 && row.charCodeAt(before) === 92) {
        before--;
      }
      if ((bar - before) % 2 === 1) {
        let a = bar;
        let b = bar + 1;
        while (a > cursor && isPadding(row.charCodeAt(a - 1))) a--;
        while (b < row.length && isPadding(row.charCodeAt(b))) b++;
        gaps.push([at + a, at + b, a > 0 && b < row.length]);
        cursor = b;
      } else {
        cursor = bar + 1;
      }
    }
  };

  let previous = null;
  let inTable = false;
  for (const { first: at, after, line, fenced } of blockLines(source, first)) {
    let quote = 0;
    while (true) {
      const qm = line.slice(quote).match(/^ ? ? ?>[ \t]?/);
      if (!qm) break;
      quote += qm[0].length;
    }
    const row = !fenced && line.indexOf('|', quote) !== -1 ? line.slice(quote) : null;
    if (!row) {
      previous = null;
      inTable = false;
    } else if (inTable) {
      cells(at + quote, row);
    } else {
      const cm = row.match(/^\s*\|?\s*(.*?)\s*\|?\s*$/);
      const inner = cm ? cm[1] : '';
      let delimiter = previous !== null;
      if (delimiter) {
        const cols = inner.split('|');
        for (const col of cols) {
          if (!/^\s*:?-+:?\s*$/.test(col)) {
            delimiter = false;
            break;
          }
        }
      }
      if (delimiter) {
        cells(previous.at, previous.row);
        gaps.push([at, after, false]);
        inTable = true;
      }
      previous = { at: at + quote, row };
    }
  }
  gaps.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
}

function project(source, first, gaps) {
  const chunks = [];
  const runs = [];
  let size = 0;
  let cursor = first;

  const append = (a, b, fold) => {
    if (a >= b) return;
    const prev = runs.length > 0 ? runs[runs.length - 1] : null;
    if (fold && prev && prev[3]) {
      prev[2] = b;
      return;
    }
    const text = fold ? ' ' : source.slice(a, b);
    runs.push([size, a, b, fold]);
    chunks.push(text);
    size += text.length;
  };

  const keep = (a, b) => {
    let from = a;
    let pos = a;
    const wsRe = /\s+/g;
    while (pos < b) {
      wsRe.lastIndex = pos;
      const m = wsRe.exec(source);
      if (!m || m.index >= b) break;
      const space = m.index;
      const next = Math.min(m.index + m[0].length, b);
      pos = next;
      if (next !== space + 1 || source.charCodeAt(space) !== 32) {
        append(from, space, false);
        append(space, next, true);
        from = next;
      }
    }
    append(from, b, false);
  };

  for (const range of gaps) {
    keep(cursor, range[0]);
    if (range[2] && range[0] >= cursor) {
      append(range[0], range[1], true);
    }
    cursor = Math.max(cursor, range[1]);
  }
  keep(cursor, source.length);
  return { text: chunks.join(''), runs };
}

function sourceIndex(runs, at, isEnd) {
  let lo = 0;
  let hi = runs.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (runs[mid][0] <= at) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const run = runs[lo];
  if (run[3] && isEnd) {
    return run[2] - 1;
  }
  return run[1] + at - run[0];
}

function findMatches(source, first, selection) {
  if (!selection || !/\S/.test(selection)) {
    return [];
  }
  const trimmed = selection.trim();
  const matches = [];
  const seen = new Set();

  const collect = (text, needle, startAt, runs, caseInsensitive = false) => {
    const haystack = caseInsensitive ? text.toLowerCase() : text;
    const query = caseInsensitive ? needle.toLowerCase() : needle;
    let at = startAt;
    while (true) {
      const idx = haystack.indexOf(query, at);
      if (idx === -1) return true;
      at = idx + 1;
      let a = idx;
      let b = idx + query.length - 1;
      if (runs) {
        a = sourceIndex(runs, a, false);
        b = sourceIndex(runs, b, true);
      }
      const key = `${a}:${b}`;
      if (!seen.has(key)) {
        if (matches.length === MAX_CONTEXT_MATCHES) {
          return false;
        }
        seen.add(key);
        matches.push({ first: a, after: b + 1 });
      }
    }
  };

  if (!collect(source, trimmed, first, null)) {
    return null;
  }

  const needle = trimmed.replace(/\s+/g, ' ');
  const collectProjection = (gaps, caseInsensitive = false) => {
    const { text, runs } = project(source, first, gaps);
    return collect(text, needle, 0, runs, caseInsensitive);
  };

  const hasWhitespace = /\s/.test(trimmed);
  if (hasWhitespace && !collectProjection([])) {
    return null;
  }

  const gaps = markupGaps(source, first);
  if (gaps.length > 0 && !collectProjection(gaps)) {
    return null;
  }

  const hasPipe = source.indexOf('|', first) !== -1;
  let usedTableGaps = false;
  if (
    (trimmed.includes('\t') || (matches.length === 0 && hasWhitespace)) &&
    hasPipe
  ) {
    tableGaps(source, first, gaps);
    usedTableGaps = true;
    if (!collectProjection(gaps)) {
      return null;
    }
  }

  if (matches.length === 0) {
    if (!collectProjection(gaps, true)) {
      return null;
    }
    if (!usedTableGaps && hasPipe) {
      tableGaps(source, first, gaps);
      if (!collectProjection(gaps, true)) {
        return null;
      }
    }
  }

  matches.sort((a, b) => a.first - b.first || a.after - b.after);
  return matches;
}

function positionAt(source, at) {
  let line = 1;
  let start = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (true) {
    let eol = start;
    while (eol < source.length) {
      const code = source.charCodeAt(eol);
      if (code === 10 || code === 13) break;
      eol++;
    }
    if (eol >= source.length || eol >= at) {
      const col = countCodePoints(source, start, at) + 1;
      return { line, col, lineStart: start, lineEnd: eol };
    }
    const nextLine = eol + (source.charCodeAt(eol) === 13 && source.charCodeAt(eol + 1) === 10 ? 2 : 1);
    if (nextLine > at) {
      const col = countCodePoints(source, start, eol) + 1;
      return { line, col, lineStart: start, lineEnd: eol };
    }
    line++;
    start = nextLine;
  }
}

function describeMatch(source, match) {
  const startPos = positionAt(source, match.first);
  const endPos = positionAt(source, match.after);
  const location = `${startPos.line}:${startPos.col}-${endPos.line}:${endPos.col}`;
  const lineText = source.slice(startPos.lineStart, startPos.lineEnd);
  return {
    location,
    detail: truncateCodePoints(lineText, 120),
  };
}

function formatAgentContext(paths, location, excerpt) {
  const pathList = Array.isArray(paths) ? paths : [paths];
  let length = 3;
  const candidates = [...pathList, excerpt];
  for (const text of candidates) {
    const str = String(text || '');
    const re = /`+/g;
    let m;
    while ((m = re.exec(str)) !== null) {
      length = Math.max(length, m[0].length + 1);
    }
  }
  const fence = '`'.repeat(length);
  const sourceLines = pathList.map((p) => `Source: ${p}:${location}`).join('\n');
  return `${fence}agent-context\n${sourceLines}\n\n${excerpt}\n${fence}\n\n`;
}

function editorLocationFromRange(editor, from, to) {
  const fromLineText = typeof editor.getLine === 'function' ? editor.getLine(from.line) : '';
  const toLineText = typeof editor.getLine === 'function' ? editor.getLine(to.line) : '';
  const fromSkip = from.line === 0 && fromLineText.charCodeAt(0) === 0xfeff ? 1 : 0;
  const toSkip = to.line === 0 && toLineText.charCodeAt(0) === 0xfeff ? 1 : 0;
  const startCol = countCodePoints(fromLineText, fromSkip, Math.max(fromSkip, from.ch)) + 1;
  const endCol = countCodePoints(toLineText, toSkip, Math.max(toSkip, to.ch)) + 1;
  return `${from.line + 1}:${startCol}-${to.line + 1}:${endCol}`;
}

class AgentContextLocationModal extends SuggestModal {
  constructor(app, items, onChoose) {
    super(app);
    this.items = items;
    this.onChoose = onChoose;
    this.setPlaceholder('Select matching Markdown source range...');
  }

  getSuggestions(query) {
    const q = (query || '').trim().toLowerCase();
    if (!q) return this.items;
    return this.items.filter(
      (item) =>
        item.location.toLowerCase().includes(q) ||
        item.detail.toLowerCase().includes(q)
    );
  }

  renderSuggestion(item, el) {
    el.addClass('agent-context-suggestion');
    const locEl = el.createDiv({ cls: 'agent-context-location' });
    locEl.setText(item.location);
    const detailEl = el.createDiv({ cls: 'agent-context-detail' });
    detailEl.setText(item.detail);
  }

  onChooseSuggestion(item) {
    this.onChoose(item.match);
  }
}

class AgentContextSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName('Path format')
      .setDesc('How file and image paths are formatted for AI agents.')
      .addDropdown((dropdown) =>
        dropdown
          .addOption('both', 'Both absolute and vault-relative')
          .addOption('absolute', 'Absolute filesystem path only')
          .addOption('vaultRelative', 'Vault-relative path only')
          .setValue(this.plugin.settings.pathFormat)
          .onChange(async (value) => {
            this.plugin.settings.pathFormat = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Expand selected groups')
      .setDesc('When a canvas group is selected, automatically include all nodes inside it.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.expandGroups)
          .onChange(async (value) => {
            this.plugin.settings.expandGroups = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Include edges between selected nodes')
      .setDesc('Include connection relationships (from -> to and edge labels) among selected nodes.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeEdges)
          .onChange(async (value) => {
            this.plugin.settings.includeEdges = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Include Markdown note content')
      .setDesc('Read and embed the content (or referenced #heading/#^block) of selected .md file nodes.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeNoteContent)
          .onChange(async (value) => {
            this.plugin.settings.includeNoteContent = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Max lines per embedded note')
      .setDesc('Truncate embedded Markdown note content after this many lines (0 = unlimited).')
      .addText((text) =>
        text
          .setPlaceholder('300')
          .setValue(String(this.plugin.settings.maxNoteLines))
          .onChange(async (value) => {
            const parsed = parseInt(value, 10);
            this.plugin.settings.maxNoteLines = Number.isFinite(parsed) && parsed >= 0 ? parsed : 300;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Include surrounding node text on text selection')
      .setDesc('When copying a highlighted text segment inside a node, also include the full node text below it.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeSurroundingTextOnSelection)
          .onChange(async (value) => {
            this.plugin.settings.includeSurroundingTextOnSelection = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Include quick image path list')
      .setDesc('Append a deduplicated list of all referenced image paths at the end of the copied context.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeQuickImageList)
          .onChange(async (value) => {
            this.plugin.settings.includeQuickImageList = value;
            await this.plugin.saveSettings();
          })
      );
  }
}

module.exports = class AgentContextPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.addSettingTab(new AgentContextSettingTab(this.app, this));

    this.addCommand({
      id: 'copy-agent-context',
      name: 'Copy active selection',
      checkCallback: (checking) => {
        const canvasView = this.getActiveCanvasView();
        if (canvasView) {
          if (!checking) {
            this.copyCanvasContext(canvasView, { includeNeighbors: false });
          }
          return true;
        }
        const mdView = this.getActiveMarkdownView();
        if (mdView) {
          if (!checking) {
            this.copyMarkdownContext(mdView);
          }
          return true;
        }
        return false;
      },
    });

    this.addCommand({
      id: 'copy-canvas-selection-context',
      name: 'Copy canvas selection context',
      checkCallback: (checking) => {
        const view = this.getActiveCanvasView();
        if (!view) return false;
        if (!checking) {
          this.copyCanvasContext(view, { includeNeighbors: false });
        }
        return true;
      },
    });

    this.addCommand({
      id: 'copy-canvas-selection-with-neighbors',
      name: 'Copy canvas selection and connected neighbors',
      checkCallback: (checking) => {
        const view = this.getActiveCanvasView();
        if (!view) return false;
        if (!checking) {
          this.copyCanvasContext(view, { includeNeighbors: true });
        }
        return true;
      },
    });

    this.addCommand({
      id: 'copy-canvas-image-to-clipboard',
      name: 'Copy selected canvas image',
      checkCallback: (checking) => {
        const view = this.getActiveCanvasView();
        if (!view) return false;
        const imgNode = this.getSingleSelectedImageNode(view);
        if (!imgNode) return false;
        if (!checking) {
          this.copyImageNodeToClipboard(imgNode);
        }
        return true;
      },
    });

    this.registerEvent(
      this.app.workspace.on('canvas:node-menu', (menu, node) => {
        const view = this.getActiveCanvasView();
        if (!view) return;
        menu.addSeparator();
        menu.addItem((item) =>
          item
            .setTitle('Copy node context (agent)')
            .setIcon('clipboard-copy')
            .onClick(() => {
              this.copyCanvasContext(view, { fallbackNode: node, includeNeighbors: false });
            })
        );
        menu.addItem((item) =>
          item
            .setTitle('Copy node and connected neighbors (agent)')
            .setIcon('git-fork')
            .onClick(() => {
              this.copyCanvasContext(view, { fallbackNode: node, includeNeighbors: true });
            })
        );
        const norm = normalizeNode(node);
        if (this.isImageFileNode(norm)) {
          menu.addItem((item) =>
            item
              .setTitle('Copy image to clipboard')
              .setIcon('image')
              .onClick(() => this.copyImageNodeToClipboard(norm))
          );
        }
      })
    );

    this.registerEvent(
      this.app.workspace.on('canvas:selection-menu', (menu, canvas) => {
        const view = this.getActiveCanvasView();
        if (!view) return;
        menu.addSeparator();
        menu.addItem((item) =>
          item
            .setTitle('Copy selection context (agent)')
            .setIcon('clipboard-copy')
            .onClick(() => {
              this.copyCanvasContext(view, { canvasOverride: canvas, includeNeighbors: false });
            })
        );
        menu.addItem((item) =>
          item
            .setTitle('Copy selection and connected neighbors (agent)')
            .setIcon('git-fork')
            .onClick(() => {
              this.copyCanvasContext(view, { canvasOverride: canvas, includeNeighbors: true });
            })
        );
      })
    );

    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor) => {
        const canvasView = this.getActiveCanvasView();
        if (canvasView) {
          if (!editor || !editor.somethingSelected()) return;
          menu.addSeparator();
          menu.addItem((item) =>
            item
              .setTitle('Copy selected text and node context (agent)')
              .setIcon('clipboard-copy')
              .onClick(() => {
                this.copyCanvasContext(canvasView, { includeNeighbors: false });
              })
          );
          return;
        }
        const mdView = this.getActiveMarkdownView();
        if (!mdView || !mdView.file) return;
        const hasSelection = editor && typeof editor.somethingSelected === 'function' && editor.somethingSelected() && /\S/.test(editor.getSelection());
        menu.addSeparator();
        menu.addItem((item) =>
          item
            .setTitle(hasSelection ? 'Copy as agent context' : 'Copy note path')
            .setIcon('clipboard-copy')
            .onClick(() => {
              this.copyMarkdownContext(mdView);
            })
        );
      })
    );

    this.registerDomEvent(document, 'contextmenu', (evt) => {
      const mdView = this.getActiveMarkdownView();
      if (!mdView || !mdView.file || typeof mdView.getMode !== 'function') {
        return;
      }
      const mode = mdView.getMode();
      if (mode === 'preview') {
        const previewContainer = this.getMarkdownPreviewContainer(mdView);
        if (!previewContainer || !evt.target || !previewContainer.contains(evt.target)) {
          return;
        }
      } else if (mode === 'source') {
        const editor = mdView.editor;
        const editorHasSel = editor && typeof editor.somethingSelected === 'function' && editor.somethingSelected() && /\S/.test(editor.getSelection());
        if (editorHasSel) {
          return;
        }
        const inWidget = evt.target && typeof evt.target.closest === 'function' && evt.target.closest('.cm-callout, .cm-embed-block, .cm-table-widget');
        if (!inWidget) {
          return;
        }
      } else {
        return;
      }
      const selText = this.getMarkdownDomSelection(mdView);
      if (!selText || !/\S/.test(selText)) {
        return;
      }
      evt.preventDefault();
      const menu = new Menu();
      menu.addItem((item) =>
        item
          .setTitle('Copy')
          .setIcon('copy')
          .onClick(() => {
            this.writeClipboard(selText);
          })
      );
      menu.addItem((item) =>
        item
          .setTitle('Copy as agent context')
          .setIcon('clipboard-copy')
          .onClick(() => {
            this.copyMarkdownContext(mdView, selText);
          })
      );
      menu.showAtMouseEvent(evt);
    });
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  getActiveCanvasView() {
    const activeView = this.app.workspace.getActiveViewOfType(ItemView);
    if (activeView && activeView.getViewType() === 'canvas') {
      return activeView;
    }
    if (typeof this.app.workspace.getMostRecentLeaf === 'function') {
      const leaf = this.app.workspace.getMostRecentLeaf();
      if (leaf && leaf.view && leaf.view.getViewType() === 'canvas') {
        return leaf.view;
      }
    }
    return null;
  }

  getActiveMarkdownView() {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (activeView) return activeView;
    if (typeof this.app.workspace.getMostRecentLeaf === 'function') {
      const leaf = this.app.workspace.getMostRecentLeaf();
      if (leaf && leaf.view && leaf.view.getViewType() === 'markdown') {
        return leaf.view;
      }
    }
    return null;
  }

  getMarkdownPreviewContainer(view) {
    if (!view || !view.contentEl) return null;
    return view.contentEl.querySelector('.markdown-preview-view') || view.contentEl;
  }

  getMarkdownDomSelection(view) {
    const domSel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
    if (!domSel || domSel.isCollapsed) return '';
    const mode = view && typeof view.getMode === 'function' ? view.getMode() : 'preview';
    const container = mode === 'preview'
      ? this.getMarkdownPreviewContainer(view)
      : (view && view.contentEl ? view.contentEl : null);
    if (!container) return '';
    const anchorIn = domSel.anchorNode && container.contains(domSel.anchorNode);
    const focusIn = domSel.focusNode && container.contains(domSel.focusNode);
    if (!anchorIn && !focusIn) return '';
    return domSel.toString();
  }

  getMarkdownPreviewSelection(view) {
    return this.getMarkdownDomSelection(view);
  }

  getFormattedPaths(vaultPath) {
    if (!vaultPath) return [];
    const absPath = this.toAbsolutePath(vaultPath);
    if (this.settings.pathFormat === 'absolute') {
      return [absPath];
    }
    if (this.settings.pathFormat === 'vaultRelative') {
      return [vaultPath];
    }
    return [absPath, vaultPath];
  }

  async writeClipboard(text, noticeMessage = null) {
    try {
      await navigator.clipboard.writeText(text);
      if (noticeMessage) {
        new Notice(noticeMessage);
      }
      return true;
    } catch (err) {
      console.error('[agent-context] clipboard write failed:', err);
      new Notice('Failed to copy to clipboard. Check the console for details.');
      return false;
    }
  }

  async copyMarkdownNotePath(file) {
    const paths = this.getFormattedPaths(file.path);
    if (paths.length === 0) return;
    await this.writeClipboard(paths.join('\n'), 'Copied note path');
  }

  async copyMarkdownContext(view, selectionOverride = null) {
    const file = view && view.file;
    if (!file) {
      new Notice('No active Markdown file');
      return;
    }

    const mode = typeof view.getMode === 'function' ? view.getMode() : 'source';
    const paths = this.getFormattedPaths(file.path);

    if (mode === 'source' && selectionOverride === null) {
      const editor = view.editor;
      const from = editor && typeof editor.getCursor === 'function' ? editor.getCursor('from') : null;
      const to = editor && typeof editor.getCursor === 'function' ? editor.getCursor('to') : null;
      const excerpt = editor && from && to && typeof editor.getRange === 'function'
        ? editor.getRange(from, to)
        : '';
      if (excerpt && /\S/.test(excerpt)) {
        const location = editorLocationFromRange(editor, from, to);
        const formatted = formatAgentContext(paths, location, excerpt);
        await this.writeClipboard(formatted, `Copied as Agent Context: ${location}`);
        return;
      }
      const domSelection = this.getMarkdownDomSelection(view);
      if (!domSelection || !/\S/.test(domSelection)) {
        await this.copyMarkdownNotePath(file);
        return;
      }
      selectionOverride = domSelection;
    }

    const selection = selectionOverride !== null
      ? selectionOverride
      : this.getMarkdownDomSelection(view);
    if (!selection || !/\S/.test(selection)) {
      await this.copyMarkdownNotePath(file);
      return;
    }

    const source = mode === 'source' && view.editor && typeof view.editor.getValue === 'function'
      ? view.editor.getValue()
      : await this.app.vault.cachedRead(file);
    const first = bodyStart(source);
    const matches = findMatches(source, first, selection);

    if (matches === null) {
      new Notice('Too many matching source ranges — select a longer excerpt.');
      return;
    }
    if (matches.length === 0) {
      new Notice('Could not locate this selection in Markdown — try selecting a smaller excerpt.');
      return;
    }

    const copyMatch = async (match) => {
      const info = describeMatch(source, match);
      const excerpt = source.slice(match.first, match.after);
      const formatted = formatAgentContext(paths, info.location, excerpt);
      await this.writeClipboard(formatted, `Copied as Agent Context: ${info.location}`);
    };

    if (matches.length === 1) {
      await copyMatch(matches[0]);
      return;
    }

    const items = matches.map((match) => {
      const info = describeMatch(source, match);
      return {
        location: info.location,
        detail: info.detail,
        match,
      };
    });

    new AgentContextLocationModal(this.app, items, (chosenMatch) => {
      copyMatch(chosenMatch);
    }).open();
  }

  getVaultBasePath() {
    const adapter = this.app.vault.adapter;
    if (adapter && typeof adapter.getBasePath === 'function') {
      return adapter.getBasePath();
    }
    if (adapter && typeof adapter.basePath === 'string') {
      return adapter.basePath;
    }
    return '';
  }

  toAbsolutePath(vaultPath) {
    if (!vaultPath) return '';
    const base = this.getVaultBasePath();
    if (!base) return vaultPath;
    return path.join(base, vaultPath);
  }

  formatPathLines(vaultPath, labelPrefix = '') {
    const absPath = this.toAbsolutePath(vaultPath);
    const prefix = labelPrefix ? `${labelPrefix} ` : '';
    if (this.settings.pathFormat === 'absolute') {
      return [`- **${prefix}Absolute Path**: \`${absPath}\``];
    }
    if (this.settings.pathFormat === 'vaultRelative') {
      return [`- **${prefix}Vault Path**: \`${vaultPath}\``];
    }
    return [
      `- **${prefix}Absolute Path**: \`${absPath}\``,
      `- **${prefix}Vault Path**: \`${vaultPath}\``,
    ];
  }

  resolveVaultFile(linkpath, sourcePath) {
    if (!linkpath) return null;
    const direct = this.app.vault.getAbstractFileByPath(linkpath);
    if (direct instanceof TFile) return direct;
    return this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath || '');
  }

  isImageFileNode(norm) {
    if (norm.type !== 'file' || !norm.filePath) return false;
    const ext = path.posix.extname(norm.filePath).replace(/^\./, '');
    return isImageExtension(ext);
  }

  getSingleSelectedImageNode(view) {
    const canvas = view && view.canvas;
    if (!canvas || !canvas.selection || canvas.selection.size !== 1) return null;
    const [only] = Array.from(canvas.selection);
    if (!only || !only.id) return null;
    const norm = normalizeNode(only);
    return this.isImageFileNode(norm) ? norm : null;
  }

  detectActiveTextSelection(allNodes) {
    const activeEditor = this.app.workspace.activeEditor && this.app.workspace.activeEditor.editor;
    if (activeEditor && typeof activeEditor.somethingSelected === 'function' && activeEditor.somethingSelected()) {
      const selectedText = activeEditor.getSelection();
      if (selectedText && selectedText.trim()) {
        const owner = allNodes.find((n) => n.raw.child && n.raw.child.editor === activeEditor) || null;
        return { text: selectedText, ownerId: owner ? owner.id : null };
      }
    }

    const domSel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
    const domText = domSel ? domSel.toString() : '';
    if (domText && domText.trim()) {
      const anchorNode = domSel.anchorNode;
      const owner = anchorNode
        ? allNodes.find((n) => n.raw.nodeEl && n.raw.nodeEl.contains(anchorNode))
        : null;
      if (owner) {
        return { text: domText, ownerId: owner.id };
      }
    }

    return null;
  }

  collectNodesAndEdges(canvas, options = {}) {
    const { fallbackNode = null, includeNeighbors = false } = options;
    const allNodesMap = new Map();
    if (canvas.nodes && typeof canvas.nodes.values === 'function') {
      for (const rawNode of canvas.nodes.values()) {
        const norm = normalizeNode(rawNode);
        allNodesMap.set(norm.id, norm);
      }
    }
    const allNodes = Array.from(allNodesMap.values());

    const activeSelection = this.detectActiveTextSelection(allNodes);

    // Determine seed selected nodes
    const selectedIds = new Set();
    if (canvas.selection && canvas.selection.size > 0) {
      for (const item of canvas.selection) {
        if (item && item.id && allNodesMap.has(item.id)) {
          selectedIds.add(item.id);
        }
      }
    }
    if (selectedIds.size === 0 && fallbackNode && fallbackNode.id && allNodesMap.has(fallbackNode.id)) {
      selectedIds.add(fallbackNode.id);
    }
    if (selectedIds.size === 0 && activeSelection && activeSelection.ownerId) {
      selectedIds.add(activeSelection.ownerId);
    }

    // Expand Groups recursively if enabled
    if (this.settings.expandGroups) {
      let added = true;
      while (added) {
        added = false;
        for (const id of Array.from(selectedIds)) {
          const groupNode = allNodesMap.get(id);
          if (!groupNode || groupNode.type !== 'group') continue;
          for (const candidate of allNodes) {
            if (!selectedIds.has(candidate.id) && isNodeInsideGroup(candidate, groupNode)) {
              selectedIds.add(candidate.id);
              added = true;
            }
          }
        }
      }
    }

    // Collect edges
    const allEdges = [];
    if (canvas.edges && typeof canvas.edges.values === 'function') {
      for (const edge of canvas.edges.values()) {
        const fromId = edge.from && edge.from.node ? edge.from.node.id : null;
        const toId = edge.to && edge.to.node ? edge.to.node.id : null;
        if (!fromId || !toId) continue;
        allEdges.push({
          id: edge.id || '',
          fromId,
          toId,
          label: typeof edge.label === 'string' ? edge.label : (edge.unknownData && edge.unknownData.label) || '',
        });
      }
    }

    // Optionally expand 1-hop neighbors
    if (includeNeighbors && selectedIds.size > 0) {
      const baseIds = new Set(selectedIds);
      for (const e of allEdges) {
        if (baseIds.has(e.fromId) && allNodesMap.has(e.toId)) {
          selectedIds.add(e.toId);
        }
        if (baseIds.has(e.toId) && allNodesMap.has(e.fromId)) {
          selectedIds.add(e.fromId);
        }
      }
    }

    const collectedNodes = Array.from(selectedIds)
      .map((id) => allNodesMap.get(id))
      .filter(Boolean)
      .sort((a, b) => {
        if (Math.abs(a.y - b.y) > 24) return a.y - b.y;
        return a.x - b.x;
      });

    const relevantEdges = allEdges.filter(
      (e) => selectedIds.has(e.fromId) && selectedIds.has(e.toId)
    );

    // Map each node to its enclosing group(s) among allNodes
    const allGroups = allNodes.filter((n) => n.type === 'group');
    const parentGroupMap = new Map();
    for (const node of collectedNodes) {
      const enclosing = allGroups
        .filter((g) => isNodeInsideGroup(node, g))
        .sort((g1, g2) => g1.width * g1.height - g2.width * g2.height);
      if (enclosing.length > 0) {
        parentGroupMap.set(node.id, enclosing[0]);
      }
    }

    return {
      nodes: collectedNodes,
      edges: relevantEdges,
      nodesMap: allNodesMap,
      parentGroupMap,
      activeSelection,
    };
  }

  async readMarkdownExcerpt(tfile, subpath) {
    const content = await this.app.vault.cachedRead(tfile);
    const lines = content.split(/\r?\n/);

    if (subpath && subpath.startsWith('#^')) {
      const blockId = subpath.slice(2).trim();
      const cache = this.app.metadataCache.getFileCache(tfile);
      const block = cache && cache.blocks && cache.blocks[blockId];
      if (block && block.position) {
        const start = block.position.start.line;
        const end = block.position.end.line;
        return {
          text: lines.slice(start, end + 1).join('\n'),
          truncated: false,
          lineRange: [start + 1, end + 1],
        };
      }
    } else if (subpath && subpath.startsWith('#')) {
      const targetHeading = subpath.slice(1).trim().toLowerCase();
      const cache = this.app.metadataCache.getFileCache(tfile);
      const headings = (cache && cache.headings) || [];
      const idx = headings.findIndex((h) => h.heading.trim().toLowerCase() === targetHeading);
      if (idx !== -1) {
        const startHeading = headings[idx];
        const startLine = startHeading.position.start.line;
        let endLine = lines.length - 1;
        for (let i = idx + 1; i < headings.length; i++) {
          if (headings[i].level <= startHeading.level) {
            endLine = headings[i].position.start.line - 1;
            break;
          }
        }
        const slice = lines.slice(startLine, endLine + 1);
        return this.applyLineLimit(slice, startLine + 1);
      }
    }

    return this.applyLineLimit(lines, 1);
  }

  applyLineLimit(lines, startLineOneBased) {
    const maxLines = this.settings.maxNoteLines;
    if (maxLines > 0 && lines.length > maxLines) {
      const sliced = lines.slice(0, maxLines);
      return {
        text: sliced.join('\n'),
        truncated: true,
        totalLines: lines.length,
        lineRange: [startLineOneBased, startLineOneBased + sliced.length - 1],
      };
    }
    return {
      text: lines.join('\n'),
      truncated: false,
      totalLines: lines.length,
      lineRange: [startLineOneBased, startLineOneBased + lines.length - 1],
    };
  }

  resolveEmbeddedImages(markdown, sourcePath) {
    const rawTargets = extractImageLinksFromMarkdown(markdown);
    const resolved = [];
    for (const target of rawTargets) {
      const file = this.resolveVaultFile(target, sourcePath);
      if (file instanceof TFile) {
        resolved.push({
          raw: target,
          vaultPath: file.path,
          absPath: this.toAbsolutePath(file.path),
        });
      } else {
        resolved.push({
          raw: target,
          vaultPath: target,
          absPath: this.toAbsolutePath(target),
        });
      }
    }
    return resolved;
  }

  async copyCanvasContext(view, options = {}) {
    const canvas = options.canvasOverride || view.canvas;
    const canvasFile = view.file;
    if (!canvas) {
      new Notice('Unable to read the active canvas instance.');
      return;
    }

    const {
      nodes,
      edges,
      nodesMap,
      parentGroupMap,
      activeSelection,
    } = this.collectNodesAndEdges(canvas, options);

    if (nodes.length === 0 && !activeSelection) {
      new Notice('Select at least one canvas node, text segment, or image first.');
      return;
    }

    const canvasVaultPath = canvasFile ? canvasFile.path : '(unsaved canvas)';
    const out = [];
    out.push(`## Canvas Context: \`${canvasVaultPath}\``);
    out.push('');
    if (canvasFile) {
      out.push(...this.formatPathLines(canvasFile.path, 'Canvas'));
    }
    const groupCount = nodes.filter((n) => n.type === 'group').length;
    out.push(`- **Selection**: ${nodes.length} node(s)${groupCount ? ` (${groupCount} group)` : ''}, ${edges.length} edge(s)`);
    out.push('');

    if (activeSelection) {
      out.push('### Selected Text Segment (Active Editor)');
      if (activeSelection.ownerId && nodesMap.has(activeSelection.ownerId)) {
        const owner = nodesMap.get(activeSelection.ownerId);
        out.push(`- **Source Node**: \`${owner.id}\` (${summarizeNodeTitle(owner)})`);
      }
      out.push('');
      out.push('```markdown');
      out.push(activeSelection.text);
      out.push('```');
      out.push('');
    }

    const allImageRefs = new Map(); // absPath -> { vaultPath, absPath }
    const addImageRef = (vaultPath, absPath) => {
      const key = absPath || vaultPath;
      if (key && !allImageRefs.has(key)) {
        allImageRefs.set(key, { vaultPath, absPath });
      }
    };

    if (nodes.length > 0) {
      out.push('### Nodes');
      out.push('');

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const parentGroup = parentGroupMap.get(n.id);
        const groupTag = parentGroup ? `, in group: \`${parentGroup.label || parentGroup.id}\`` : '';
        const typeLabel = this.isImageFileNode(n)
          ? 'Image'
          : n.type === 'file'
            ? 'File'
            : n.type === 'group'
              ? 'Group'
              : n.type === 'link'
                ? 'Link'
                : 'Text';

        out.push(`#### ${i + 1}. [${typeLabel}] ${summarizeNodeTitle(n)} (id: \`${n.id}\`${groupTag})`);
        out.push('');

        if (n.type === 'group') {
          const children = nodes.filter((c) => isNodeInsideGroup(c, n));
          out.push(`- **Label**: ${n.label || '(unnamed group)'}`);
          out.push(`- **Contained Selected Nodes**: ${children.length}`);
          out.push('');
        } else if (n.type === 'text') {
          const isActiveOwner = activeSelection && activeSelection.ownerId === n.id;
          if (!isActiveOwner || this.settings.includeSurroundingTextOnSelection) {
            out.push('```markdown');
            out.push(n.text || '');
            out.push('```');
            out.push('');
          } else {
            out.push('_Full node text omitted (see Selected Text Segment above)._');
            out.push('');
          }
          const embedded = this.resolveEmbeddedImages(n.text, canvasVaultPath);
          if (embedded.length > 0) {
            out.push('- **Embedded Images**:');
            for (const img of embedded) {
              addImageRef(img.vaultPath, img.absPath);
              out.push(`  - \`${img.vaultPath}\` -> \`${img.absPath}\``);
            }
            out.push('');
          }
        } else if (n.type === 'file') {
          const tfile = n.fileObj || this.resolveVaultFile(n.filePath, canvasVaultPath);
          const resolvedVaultPath = tfile ? tfile.path : n.filePath;
          out.push(...this.formatPathLines(resolvedVaultPath));
          if (n.subpath) {
            out.push(`- **Subpath**: \`${n.subpath}\``);
          }

          if (this.isImageFileNode(n)) {
            addImageRef(resolvedVaultPath, this.toAbsolutePath(resolvedVaultPath));
            out.push('');
          } else if (tfile && tfile.extension && tfile.extension.toLowerCase() === 'md' && this.settings.includeNoteContent) {
            const excerpt = await this.readMarkdownExcerpt(tfile, n.subpath);
            if (excerpt.lineRange) {
              out.push(`- **Lines**: ${excerpt.lineRange[0]}–${excerpt.lineRange[1]}${excerpt.truncated ? ` (truncated from ${excerpt.totalLines} lines)` : ''}`);
            }
            out.push('');
            out.push('```markdown');
            out.push(excerpt.text);
            out.push('```');
            out.push('');

            const embedded = this.resolveEmbeddedImages(excerpt.text, resolvedVaultPath);
            if (embedded.length > 0) {
              out.push('- **Embedded Images**:');
              for (const img of embedded) {
                addImageRef(img.vaultPath, img.absPath);
                out.push(`  - \`${img.vaultPath}\` -> \`${img.absPath}\``);
              }
              out.push('');
            }
          } else {
            out.push('');
          }
        } else if (n.type === 'link') {
          out.push(`- **URL**: ${n.url}`);
          out.push('');
        }
      }
    }

    if (this.settings.includeEdges && edges.length > 0) {
      out.push('### Connections (Edges)');
      out.push('');
      for (const e of edges) {
        const fromNode = nodesMap.get(e.fromId);
        const toNode = nodesMap.get(e.toId);
        const fromName = fromNode ? `\`${fromNode.id}\` (${summarizeNodeTitle(fromNode)})` : `\`${e.fromId}\``;
        const toName = toNode ? `\`${toNode.id}\` (${summarizeNodeTitle(toNode)})` : `\`${e.toId}\``;
        const arrow = e.label ? `--[${e.label}]-->` : '-->';
        out.push(`- ${fromName} ${arrow} ${toName}`);
      }
      out.push('');
    }

    if (this.settings.includeQuickImageList && allImageRefs.size > 0) {
      out.push('### Referenced Image Paths (Quick List)');
      out.push('');
      for (const img of allImageRefs.values()) {
        if (this.settings.pathFormat === 'vaultRelative') {
          out.push(`- \`${img.vaultPath}\``);
        } else {
          out.push(`- \`${img.absPath}\``);
        }
      }
      out.push('');
    }

    const finalOutput = out.join('\n').trimEnd() + '\n';
    try {
      await navigator.clipboard.writeText(finalOutput);
      const parts = [];
      if (nodes.length > 0) parts.push(`${nodes.length} node${nodes.length === 1 ? '' : 's'}`);
      if (activeSelection) parts.push('selected text');
      if (allImageRefs.size > 0) parts.push(`${allImageRefs.size} image path${allImageRefs.size === 1 ? '' : 's'}`);
      new Notice(`Copied Canvas context (${parts.join(', ')})`);
    } catch (err) {
      console.error('[agent-context] clipboard write failed:', err);
      new Notice('Failed to copy to clipboard. Check the console for details.');
    }
  }

  async copyImageNodeToClipboard(norm) {
    const absPath = this.toAbsolutePath(norm.filePath);
    try {
      const electron = require('electron');
      if (electron && electron.clipboard && electron.nativeImage) {
        const img = electron.nativeImage.createFromPath(absPath);
        if (!img.isEmpty()) {
          electron.clipboard.writeImage(img);
          new Notice(`Copied image to clipboard: ${path.basename(absPath)}`);
          return;
        }
      }
    } catch (err) {
      console.error('[agent-context] electron image copy failed:', err);
    }
    await navigator.clipboard.writeText(absPath);
    new Notice(`Copied image path: ${absPath}`);
  }
};

module.exports._internals = {
  MAX_CONTEXT_MATCHES,
  countCodePoints,
  truncateCodePoints,
  readLine,
  bodyStart,
  blockLines,
  markupGaps,
  tableGaps,
  project,
  sourceIndex,
  findMatches,
  positionAt,
  describeMatch,
  formatAgentContext,
  editorLocationFromRange,
  AgentContextLocationModal,
};
