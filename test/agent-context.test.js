'use strict';

const assert = require('assert');
const Module = require('module');
const path = require('path');

// Track registered commands, events, dom events, notices, modals, clipboard
const state = {
  commands: [],
  workspaceEvents: [],
  domEvents: [],
  notices: [],
  openedModals: [],
  settingTabs: [],
  clipboardText: null,
  activeCanvasView: null,
  activeMarkdownView: null,
  cachedFiles: new Map(),
};

class MockPlugin {
  constructor(app, manifest) {
    this.app = app;
    this.manifest = manifest;
  }
  addSettingTab(tab) { state.settingTabs.push(tab); }
  addCommand(cmd) { state.commands.push(cmd); }
  registerEvent(ev) { state.workspaceEvents.push(ev); }
  registerDomEvent(target, type, cb) { state.domEvents.push({ target, type, cb }); }
  async loadData() { return {}; }
  async saveData() {}
}
class MockPluginSettingTab {}
class MockSetting {}
class MockNotice {
  constructor(msg) { state.notices.push(msg); }
}
class MockItemView {}
class MockMarkdownView {}
class MockMenu {
  constructor() { this.items = []; }
  addSeparator() { this.items.push({ separator: true }); return this; }
  addItem(fn) {
    const item = {
      setTitle(t) { this.title = t; return this; },
      setIcon(i) { this.icon = i; return this; },
      onClick(cb) { this.onClick = cb; return this; },
    };
    fn(item);
    this.items.push(item);
    return this;
  }
  showAtMouseEvent() {}
}
class MockSuggestModal {
  constructor(app) { this.app = app; }
  setPlaceholder(p) { this.placeholder = p; }
  open() { state.openedModals.push(this); }
}
class MockTFile {}

const obsidianStub = {
  Plugin: MockPlugin,
  PluginSettingTab: MockPluginSettingTab,
  Setting: MockSetting,
  Notice: MockNotice,
  ItemView: MockItemView,
  MarkdownView: MockMarkdownView,
  Menu: MockMenu,
  SuggestModal: MockSuggestModal,
  TFile: MockTFile,
};

// Stub document/window/navigator globals before loading plugin
global.document = {
  addEventListener() {},
  removeEventListener() {},
};
global.window = {
  getSelection() { return null; },
};
Object.defineProperty(global, 'navigator', {
  value: {
    clipboard: {
      async writeText(text) { state.clipboardText = text; },
    },
  },
  configurable: true,
});

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === 'obsidian') return 'obsidian';
  return origResolve.call(this, request, parent, isMain, options);
};
require.cache['obsidian'] = {
  id: 'obsidian',
  filename: 'obsidian',
  loaded: true,
  exports: obsidianStub,
};

const pluginPath = path.join(__dirname, '..', 'main.js');
const manifest = require(path.join(__dirname, '..', 'manifest.json'));
const AgentContextPlugin = require(pluginPath);

const {
  bodyStart,
  findMatches,
  positionAt,
  describeMatch,
  formatAgentContext,
  editorLocationFromRange,
  countCodePoints,
  truncateCodePoints,
  MAX_CONTEXT_MATCHES,
} = AgentContextPlugin._internals;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}
async function testAsync(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

(async () => {
  // 1. Export validity
  test('module.exports is a valid Plugin subclass', () => {
    assert.strictEqual(typeof AgentContextPlugin, 'function');
    assert.strictEqual(AgentContextPlugin.prototype instanceof MockPlugin, true);
  });

  // 2. formatAgentContext
  test('formatAgentContext single path, single line', () => {
    const out = formatAgentContext('/vault/note.md', '1:1-1:6', 'hello');
    assert.strictEqual(out, '```agent-context\nSource: /vault/note.md:1:1-1:6\n\nhello\n```\n\n');
  });

  test('formatAgentContext multiple paths (pathFormat: both)', () => {
    const out = formatAgentContext(['/vault/note.md', 'note.md'], '2:3-4:5', 'line2\nline3\nline4');
    assert.strictEqual(
      out,
      '```agent-context\nSource: /vault/note.md:2:3-4:5\nSource: note.md:2:3-4:5\n\nline2\nline3\nline4\n```\n\n'
    );
  });

  test('formatAgentContext dynamic backtick fence for nested code fences', () => {
    const excerpt = '```js\nconsole.log(1);\n```';
    const out = formatAgentContext('/vault/code.md', '1:1-3:4', excerpt);
    assert.strictEqual(out.startsWith('````agent-context\n'), true);
    assert.strictEqual(out.endsWith('\n````\n\n'), true);
  });

  test('formatAgentContext dynamic backtick fence for 4-backtick excerpt', () => {
    const excerpt = '````md\n```js\nx\n```\n````';
    const out = formatAgentContext('/vault/code.md', '1:1-5:5', excerpt);
    assert.strictEqual(out.startsWith('`````agent-context\n'), true);
    assert.strictEqual(out.endsWith('\n`````\n\n'), true);
  });

  // 3. Line / column calculation (1-based, half-open, Unicode code points, BOM, CRLF)
  test('positionAt 1-based ASCII', () => {
    const src = 'abc\ndef\nghi';
    assert.deepStrictEqual(positionAt(src, 0), { line: 1, col: 1, lineStart: 0, lineEnd: 3 });
    assert.deepStrictEqual(positionAt(src, 3), { line: 1, col: 4, lineStart: 0, lineEnd: 3 });
    assert.deepStrictEqual(positionAt(src, 4), { line: 2, col: 1, lineStart: 4, lineEnd: 7 });
    assert.deepStrictEqual(positionAt(src, 11), { line: 3, col: 4, lineStart: 8, lineEnd: 11 });
  });

  test('positionAt CJK and emoji surrogate pair (code point columns)', () => {
    const src = '中文🚀x';
    assert.strictEqual(countCodePoints(src), 4);
    assert.strictEqual(positionAt(src, 0).col, 1);
    assert.strictEqual(positionAt(src, 2).col, 3);
    assert.strictEqual(positionAt(src, 4).col, 4);
    assert.strictEqual(positionAt(src, 5).col, 5);
  });

  test('positionAt skips leading UTF-8 BOM', () => {
    const src = '\uFEFFhello';
    assert.deepStrictEqual(positionAt(src, 1), { line: 1, col: 1, lineStart: 1, lineEnd: 6 });
    assert.deepStrictEqual(positionAt(src, 6), { line: 1, col: 6, lineStart: 1, lineEnd: 6 });
  });

  test('positionAt CRLF treats \\r as end-of-line', () => {
    const src = 'ab\r\ncd';
    assert.deepStrictEqual(positionAt(src, 2), { line: 1, col: 3, lineStart: 0, lineEnd: 2 });
    assert.deepStrictEqual(positionAt(src, 3), { line: 1, col: 3, lineStart: 0, lineEnd: 2 });
    assert.deepStrictEqual(positionAt(src, 4), { line: 2, col: 1, lineStart: 4, lineEnd: 6 });
  });

  test('editorLocationFromRange handles emoji + BOM', () => {
    const lines = ['\uFEFF中文🚀abc', 'second line'];
    const editor = { getLine: (n) => lines[n] };
    assert.strictEqual(editorLocationFromRange(editor, { line: 0, ch: 3 }, { line: 0, ch: 8 }), '1:3-1:7');
    assert.strictEqual(editorLocationFromRange(editor, { line: 0, ch: 1 }, { line: 1, ch: 6 }), '1:1-2:7');
  });

  test('truncateCodePoints respects code points and adds ellipsis', () => {
    assert.strictEqual(truncateCodePoints('🚀'.repeat(125), 120), '🚀'.repeat(120) + '…');
    assert.strictEqual(truncateCodePoints('short', 120), 'short');
  });

  // 4. bodyStart
  test('bodyStart skips YAML frontmatter and BOM', () => {
    const src = '\uFEFF---\ntitle: Test\n---\n# Heading\n';
    const bs = bodyStart(src);
    assert.strictEqual(src.slice(bs), '# Heading\n');
  });

  test('bodyStart returns 0 when no closing frontmatter', () => {
    const src = '---\ntitle: Unclosed\nhello';
    assert.strictEqual(bodyStart(src), 0);
  });

  // 5. findMatches (Reading mode source matcher)
  test('findMatches exact match and empty selection', () => {
    const src = 'Alpha beta gamma.\nSecond line.';
    assert.deepStrictEqual(findMatches(src, 0, ''), []);
    assert.deepStrictEqual(findMatches(src, 0, '   \n\t '), []);
    const m = findMatches(src, 0, 'beta gamma');
    assert.strictEqual(m.length, 1);
    assert.strictEqual(src.slice(m[0].first, m[0].after), 'beta gamma');
    assert.strictEqual(describeMatch(src, m[0]).location, '1:7-1:17');
  });

  test('findMatches whitespace folding', () => {
    const src = 'Hello   world\nfrom   Obsidian';
    const m = findMatches(src, 0, 'Hello world from Obsidian');
    assert.strictEqual(m.length, 1);
    assert.strictEqual(src.slice(m[0].first, m[0].after), 'Hello   world\nfrom   Obsidian');
  });

  test('findMatches strips heading, bold, wikilink alias, md link, callout markup', () => {
    const src = [
      '## My Heading',
      'This is **bold** and *italic* and `code`.',
      'See [[folder/page|Display Label]] and [Docs](https://example.com).',
      '> [!note]+ Callout title',
      '> Quoted text',
    ].join('\n');

    const h = findMatches(src, 0, 'My Heading');
    assert.strictEqual(h.length, 1);
    assert.strictEqual(src.slice(h[0].first, h[0].after), 'My Heading');

    const b = findMatches(src, 0, 'This is bold and italic and code.');
    assert.strictEqual(b.length, 1);
    assert.strictEqual(src.slice(b[0].first, b[0].after), 'This is **bold** and *italic* and `code`.');

    const l = findMatches(src, 0, 'See Display Label and Docs.');
    assert.strictEqual(l.length, 1);
    assert.strictEqual(src.slice(l[0].first, l[0].after), 'See [[folder/page|Display Label]] and [Docs](https://example.com).');

    const c = findMatches(src, 0, 'Callout title Quoted text');
    assert.strictEqual(c.length, 1);
    assert.strictEqual(src.slice(c[0].first, c[0].after), 'Callout title\n> Quoted text');
  });

  test('findMatches handles Markdown table tab-separated selection', () => {
    const src = [
      '| Name | Value |',
      '| ---- | ----- |',
      '| Alpha | 100 |',
      '| Beta | 200 |',
    ].join('\n');
    const m = findMatches(src, 0, 'Alpha\t100');
    assert.strictEqual(m.length, 1);
    assert.strictEqual(src.slice(m[0].first, m[0].after), 'Alpha | 100');
  });

  test('findMatches returns multiple candidates sorted in source order', () => {
    const src = 'foo one\nfoo two\nfoo three';
    const m = findMatches(src, 0, 'foo');
    assert.strictEqual(m.length, 3);
    assert.deepStrictEqual(
      m.map((x) => describeMatch(src, x).location),
      ['1:1-1:4', '2:1-2:4', '3:1-3:4']
    );
  });

  test('findMatches returns empty array on no match and null on overflow (>30)', () => {
    assert.deepStrictEqual(findMatches('hello world', 0, 'nonexistent'), []);
    const many = Array.from({ length: MAX_CONTEXT_MATCHES + 5 }, (_, i) => `dup ${i}`).join('\n');
    assert.strictEqual(findMatches(many, 0, 'dup'), null);
  });

  test('findMatches does not strip markdown inside fenced code blocks', () => {
    const src = '```md\n**literal**\n```\nOutside **bold** text';
    const m1 = findMatches(src, 0, 'literal');
    assert.strictEqual(m1.length, 1);
    const m2 = findMatches(src, 0, '**literal**');
    assert.strictEqual(m2.length, 1);
    const m3 = findMatches(src, 0, 'Outside bold text');
    assert.strictEqual(m3.length, 1);
  });

  // 6. Plugin onload() and command registration
  const app = {
    vault: {
      adapter: { getBasePath: () => '/Users/test/Vault' },
      cachedRead: async (file) => state.cachedFiles.get(file.path) || '',
      getAbstractFileByPath: () => null,
    },
    metadataCache: {
      getFirstLinkpathDest: () => null,
      getFileCache: () => null,
    },
    workspace: {
      activeEditor: null,
      getMostRecentLeaf: () => null,
      on(eventName, cb) { return { eventName, cb }; },
      getActiveViewOfType(Type) {
        if (Type === MockMarkdownView) return state.activeMarkdownView;
        if (Type === MockItemView) return state.activeCanvasView;
        return null;
      },
    },
  };
  const plugin = new AgentContextPlugin(app, manifest);

  await testAsync('onload() registers commands with no hardcoded default hotkeys', async () => {
    await plugin.onload();
    const unified = state.commands.find((c) => c.id === 'copy-agent-context');
    assert.ok(unified, 'copy-agent-context command should be registered');
    assert.strictEqual(unified.name, 'Copy active selection');
    assert.strictEqual(unified.hotkeys, undefined, 'must not hardcode default hotkeys');

    const canvasCmds = state.commands.filter((c) => c.id.startsWith('copy-canvas-'));
    assert.strictEqual(canvasCmds.length, 3, 'all 3 Canvas commands should be preserved');
  });

  // 7. End-to-end Markdown Editor mode & Empty selection & Reading mode multi-match modal
  await testAsync('copyMarkdownContext editor mode copies agent-context fence', async () => {
    state.clipboardText = null;
    state.notices = [];
    const mdView = {
      file: { path: 'notes/demo.md' },
      getMode: () => 'source',
      editor: {
        getCursor: (which) => (which === 'from' ? { line: 1, ch: 0 } : { line: 1, ch: 5 }),
        getLine: () => 'hello world',
        getRange: () => 'hello',
      },
    };
    await plugin.copyMarkdownContext(mdView);
    assert.strictEqual(
      state.clipboardText,
      '```agent-context\nSource: /Users/test/Vault/notes/demo.md:2:1-2:6\nSource: notes/demo.md:2:1-2:6\n\nhello\n```\n\n'
    );
    assert.strictEqual(state.notices[0], 'Copied as Agent Context: 2:1-2:6');
  });

  await testAsync('copyMarkdownContext empty selection copies note path only', async () => {
    state.clipboardText = null;
    state.notices = [];
    const mdView = {
      file: { path: 'notes/demo.md' },
      getMode: () => 'source',
      editor: {
        getCursor: () => ({ line: 0, ch: 0 }),
        getLine: () => '',
        getRange: () => '   ',
      },
    };
    await plugin.copyMarkdownContext(mdView);
    assert.strictEqual(state.clipboardText, '/Users/test/Vault/notes/demo.md\nnotes/demo.md');
    assert.strictEqual(state.notices[0], 'Copied note path');
  });

  await testAsync('copyMarkdownContext reading mode opens SuggestModal on multiple matches', async () => {
    state.openedModals = [];
    state.cachedFiles.set('notes/dup.md', '---\ntags: [a]\n---\nrepeat me\nother\nrepeat me\n');
    const mdView = {
      file: { path: 'notes/dup.md' },
      getMode: () => 'preview',
    };
    await plugin.copyMarkdownContext(mdView, 'repeat me');
    assert.strictEqual(state.openedModals.length, 1);
    assert.strictEqual(state.openedModals[0].items.length, 2);
    assert.deepStrictEqual(
      state.openedModals[0].items.map((x) => x.location),
      ['4:1-4:10', '6:1-6:10']
    );
  });

  await testAsync('unified command checkCallback dispatches to Canvas or Markdown', async () => {
    const unified = state.commands.find((c) => c.id === 'copy-agent-context');
    state.activeCanvasView = null;
    state.activeMarkdownView = null;
    assert.strictEqual(unified.checkCallback(true), false);

    state.activeMarkdownView = { file: { path: 'notes/demo.md' }, getMode: () => 'source' };
    assert.strictEqual(unified.checkCallback(true), true);

    state.activeMarkdownView = null;
    state.activeCanvasView = { getViewType: () => 'canvas', canvas: {} };
    assert.strictEqual(unified.checkCallback(true), true);
  });

  // 8. Callout regression tests
  await testAsync('callout 1: Live Preview mode falls back to DOM selection and uses editor.getValue()', async () => {
    state.clipboardText = null;
    state.notices = [];
    const unsavedSource = '> [!note] Unsaved Callout\n> Fresh live preview text\n';
    const fakeNode = { id: 'callout-text' };
    const contentEl = { contains: (n) => n === fakeNode };
    const origGetSel = global.window.getSelection;
    global.window.getSelection = () => ({
      isCollapsed: false,
      anchorNode: fakeNode,
      focusNode: fakeNode,
      toString: () => 'Unsaved Callout\nFresh live preview text',
    });
    try {
      const mdView = {
        file: { path: 'notes/live.md' },
        getMode: () => 'source',
        contentEl,
        editor: {
          getCursor: () => ({ line: 0, ch: 0 }),
          getRange: () => '',
          getValue: () => unsavedSource,
        },
      };
      await plugin.copyMarkdownContext(mdView);
      assert.ok(state.clipboardText && state.clipboardText.startsWith('```agent-context\n'));
      assert.ok(state.clipboardText.includes('Unsaved Callout\n> Fresh live preview text'));
      assert.strictEqual(state.notices[0], 'Copied as Agent Context: 1:11-2:26');
    } finally {
      global.window.getSelection = origGetSel;
    }
  });

  test('callout 2: custom title + multi-line body + leading/trailing newlines', () => {
    const src = '> [!warning]+ Watch Out\n> Line one here\n> Line two here\n';
    const m = findMatches(src, 0, '\n  Watch Out\nLine one here\nLine two here  \n');
    assert.strictEqual(m.length, 1);
    assert.strictEqual(src.slice(m[0].first, m[0].after), 'Watch Out\n> Line one here\n> Line two here');
  });

  test('callout 3: bare callout without custom title matches auto-capitalized title', () => {
    const src = '> [!note]\n> Bare callout body\n';
    const m = findMatches(src, 0, 'Note\nBare callout body');
    assert.strictEqual(m.length, 1);
    assert.strictEqual(src.slice(m[0].first, m[0].after), 'note]\n> Bare callout body');
  });

  test('callout 4: callout containing bullet, numbered, and task lists', () => {
    const src = [
      '> [!info] Tasks',
      '> - item 1',
      '> - item 2',
      '> 1. first step',
      '> - [x] done item',
    ].join('\n');
    const m1 = findMatches(src, 0, 'item 1\nitem 2');
    assert.strictEqual(m1.length, 1);
    assert.strictEqual(src.slice(m1[0].first, m1[0].after), 'item 1\n> - item 2');

    const m2 = findMatches(src, 0, 'first step\ndone item');
    assert.strictEqual(m2.length, 1);
    assert.strictEqual(src.slice(m2[0].first, m2[0].after), 'first step\n> - [x] done item');
  });

  test('callout 5: callout containing a fenced code block', () => {
    const src = [
      '> [!example] Snippet',
      '> ```js',
      '> const a = 1;',
      '> const b = 2;',
      '> ```',
    ].join('\n');
    const m = findMatches(src, 0, 'const a = 1;\nconst b = 2;');
    assert.strictEqual(m.length, 1);
    assert.strictEqual(src.slice(m[0].first, m[0].after), 'const a = 1;\n> const b = 2;');
  });

  test('callout 6: nested callout', () => {
    const src = '> [!note] Outer\n> > [!tip] Inner\n> > Nested text here\n';
    const m = findMatches(src, 0, 'Inner\nNested text here');
    assert.strictEqual(m.length, 1);
    assert.strictEqual(src.slice(m[0].first, m[0].after), 'Inner\n> > Nested text here');
  });

  test('callout 7: callout containing plain [[Wikilink]] and ==highlight==', () => {
    const src = '> [!note] Refs\n> Read [[My Note]] and ==important part== now.\n';
    const m = findMatches(src, 0, 'Read My Note and important part now.');
    assert.strictEqual(m.length, 1);
    assert.strictEqual(src.slice(m[0].first, m[0].after), 'Read [[My Note]] and ==important part== now.');
  });

  test('callout 8: callout containing a Markdown table', () => {
    const src = [
      '> [!note] Matrix',
      '> | Key | Val |',
      '> | --- | --- |',
      '> | foo | bar |',
    ].join('\n');
    const m = findMatches(src, 0, 'foo\tbar');
    assert.strictEqual(m.length, 1);
    assert.strictEqual(src.slice(m[0].first, m[0].after), 'foo | bar');
  });

  console.log(`\nALL ${passed} TESTS PASSED`);
})().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
