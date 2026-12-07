import test from 'node:test';
import { matchesSelector } from './helpers/mock-dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cdp = require('../src/cdp.js');
const runtime = cdp.readRuntimeBundle();
const fileMenu = runtime.slice(runtime.indexOf("  const FILE_MENU_CLS ="), runtime.indexOf('  function isOwnPluginNode('));

function element(tag, attrs = {}) {
  return {
    tag, tagName: tag.toUpperCase(), nodeType: 1, attrs: { ...attrs }, style: {}, children: [], handlers: {}, isConnected: true,
    classList: { contains() { return false; } },
    setAttribute(key, value) { this.attrs[key] = String(value); },
    getAttribute(key) { return this.attrs[key] ?? null; },
    hasAttribute(key) { return Object.hasOwn(this.attrs, key); },
    appendChild(child) { this.children.push(child); child.parentElement = this; return child; },
    contains(child) { return this === child || this.children.some(c => c.contains(child)); },
    closest(sel) { for (let el = this; el; el = el.parentElement) if (matchesSelector(el, sel)) return el; return null; },
    querySelectorAll(sel) { return this.children.flatMap(c => [...(matchesSelector(c, sel) ? [c] : []), ...c.querySelectorAll(sel)]); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    addEventListener(type, fn) { this.handlers[type] = fn; },
    focus() { this.focused = true; },
    getClientRects() { return [this.getBoundingClientRect()]; },
    getBoundingClientRect() { return { width: 180, height: 60, left: 10, top: 12, right: 190, bottom: 72 }; },
    get offsetWidth() { return 180; }, get offsetHeight() { return 60; },
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => this !== child);
      this.isConnected = false;
    },
  };
}

function makeMenuContext() {
  const copied = [];
  const body = element('body');
  const context = vm.createContext({
    URL, document: { body, createElement: element, createElementNS: (_, tag) => element(tag), querySelectorAll: sel => body.querySelectorAll(sel) },
    window: { innerWidth: 900, innerHeight: 700 },
    navigator: { clipboard: { async writeText(value) { copied.push(value); } } },
    getLang: () => 'en', uiText: () => ({ fileMenuCopied: 'Copied' }),
    setTimeout: () => 1, clearTimeout() {},
    cfg: { fileLinkContextMenu: true, binding: '__binding' }, destroyed: false, isOwnPluginNode: () => false,
    nodeContains: (el, target) => el.contains(target),
  });
  context.runtime = vm.runInContext(`({
    get cfg() { return cfg; },
    get destroyed() { return destroyed; },
    get openFileMenu() { return openFileMenu; }
  })`, context);
  const api = vm.runInContext(fileMenu + '\n({ onDocContextMenu, closeFileLinkMenu, clearFileLinkToast, handleFileMenuResult, refreshFileMenus })', context);
  return { api, context, body, copied };
}

function eventFor(target, trusted = true) {
  return { isTrusted: trusted, target, clientX: 10, clientY: 10, preventDefault() { this.prevented = true; }, stopPropagation() {} };
}

function contextEvent({ href = '', fiberHref = '', inConversation = true } = {}) {
  const view = element('div', inConversation ? { 'data-testid': 'conversation-view' } : {});
  const target = view.appendChild(href ? element('a', { href }) : element('span', { 'data-quotable-inline': 'true' }));
  target.__reactFiber$test = { memoizedProps: { href: fiberHref } };
  return eventFor(target);
}

const labelOf = btn => btn.querySelector('span')?.textContent;
const buttonFor = (menu, label) => menu.querySelectorAll('button').find(b => labelOf(b) === label);
const openMenu = (fixture, target) => {
  const ev = eventFor(target);
  fixture.api.onDocContextMenu(ev);
  assert.equal(ev.prevented, true, 'expected a matched context menu');
  return fixture.context.runtime.openFileMenu;
};
const pick = (menu, label, trusted = true) => {
  const button = buttonFor(menu, label);
  assert.ok(button, 'missing menu button: ' + label);
  button.handlers.click(eventFor(button, trusted));
  return button;
};
const fixtureEl = (parent, tag, attrs) => parent.appendChild(element(tag, attrs));

test('chat file context menu only copies the local path from a link or mention', async () => {
  const { api, body, copied } = makeMenuContext();
  for (const [input, expected] of [
    [{ href: 'file:///c%3A/Users/Project%20Notes/test.md#L10-L20' }, 'c:\\Users\\Project Notes\\test.md'],
    [{ fiberHref: 'file:///home/user/notes.md' }, '/home/user/notes.md'],
  ]) {
    const event = contextEvent(input);
    api.onDocContextMenu(event);
    assert.equal(event.prevented, true);
    const menu = body.children[0];
    const buttons = menu.children.filter((child) => child.tag === 'button');
    assert.equal(buttons.length, 5);
    buttons[2].handlers.click(event);
    await new Promise(setImmediate);
    assert.equal(copied.at(-1), expected);
    assert.equal(body.children[0].attrs.role, 'status');
    api.clearFileLinkToast();
  }
});

test('local file actions reject remote and executable paths and construct platform-safe launch arguments', () => {
  for (const value of [
    'file://evil.example/share/report.pdf',
    'file:////server/share/report.pdf',
    'file:///C:/Temp/%22%2Fselect%2Cbad.txt',
  ]) {
    assert.equal(cdp.resolveLocalFileUri(value, 'win32'), null);
  }
  assert.equal(cdp.resolveLocalFileUri('file:////server/share/report.pdf', 'linux'), null);
  const fsApi = { realpathSync: x => x, statSync: () => ({ isDirectory: () => false, isFile: () => true }) };
  const uri = 'file:///C:/Temp/Project%20Notes/报告,1.pdf';
  const windows = cdp.prepareLocalFileAction({ mode: 'reveal', target: uri, platform: 'win32' });
  assert.equal(windows.options.env.AGY_FILE_URI, uri);
  assert.equal(windows.args.some(arg => arg.includes(uri)), false);
  const mac = cdp.prepareLocalFileAction({
    mode: 'reveal', target: 'file:///Users/alice/report.pdf', platform: 'darwin', fsApi,
  });
  assert.deepEqual(mac.args, ['-R', '/Users/alice/report.pdf']);
  const linux = cdp.prepareLocalFileAction({
    mode: 'reveal', target: 'file:///home/alice/docs/report.pdf', platform: 'linux', fsApi,
  });
  assert.deepEqual(linux.args, ['/home/alice/docs']);
});

test('macOS reveal selects packages and open checks the resolved target', () => {
  const fsApi = { realpathSync: () => '/fixtures/Example.APP', statSync: () => ({ isDirectory: () => true }) };
  const opts = { target: 'file:///fixtures/report.pdf', platform: 'darwin', fsApi };
  assert.equal(cdp.prepareLocalFileAction({ ...opts, mode: 'open' }).reason, 'blocked-extension');
  assert.deepEqual(cdp.prepareLocalFileAction({ ...opts, mode: 'reveal' }).args, ['-R', '/fixtures/Example.APP']);
  for (const uri of ['file:///C:/a%09b.pdf', 'file:///C:/a\tb.pdf', 'file:///C:/a.pdf:data', 'file:///C:/a%22.pdf']) assert.equal(cdp.resolveLocalFileUri(uri, 'win32'), null);
});

test('only the live main default world can request file actions', async () => {
  const handlers = new Map();
  const page = { url: 'https://localhost/c/01234567-89ab-cdef-0123-456789abcdef', title: 'Chat', type: 'page', webSocketDebuggerUrl: 'test' };
  const frame = { id: 'top', url: page.url };
  const allowed = cdp.trackBindingSource({ on: (k, cb) => handlers.set(k, cb), send: async () => ({ frameTree: { frame } }) }, page);
  assert.equal(await allowed(1), false);
  for (const [id, frameId, isDefault] of [[1, 'top', true], [2, 'sub', true], [3, 'top', false]]) handlers.get('Runtime.executionContextCreated')({ context: { id, auxData: { frameId, isDefault } } });
  assert.deepEqual(await Promise.all([1, 2, 3].map(id => allowed(id))), [true, false, false]);
  frame.url = "https://localhost/preview"; assert.equal(await allowed(1), false);
  frame.url = 'https://example.test/'; assert.equal(await allowed(1), false);
  frame.url = page.url; handlers.get('Runtime.executionContextsCleared')(); assert.equal(await allowed(1), false);
});

test('Windows native policy validates literal filenames without launching Explorer', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agy-link-'));
  try {
    const file = path.join(dir, '报告, notes.pdf'); const script = path.join(dir, 'notes.ps1');
    for (const p of [file, script]) writeFileSync(p, 'fixture');
    const args = cdp.prepareLocalFileAction({ mode: 'open', target: pathToFileURL(file).href, platform: 'win32' });
    const env = { ...args.options.env, AGY_SCRIPT: pathToFileURL(script).href };
    const probe = 'Add-Type -LiteralPath $env:AGY_FILE_HELPER -ErrorAction Stop; $t=[AgyClaudeStudio.WindowsFileAction]; if (!$t::Validate($env:AGY_FILE_URI,"open") -or $t::Validate($env:AGY_SCRIPT,"open") -or !$t::Validate($env:AGY_SCRIPT,"reveal")) {exit 1}';
    execFileSync(args.bin, [...args.args.slice(0,-1), probe], { env, windowsHide: true });
    const helperSrc = readFileSync(new URL('../scripts/WindowsFileAction.cs', import.meta.url), 'utf8');
    assert.ok(helperSrc.includes('ILFindLastID'), 'Windows reveal must select child PIDL via ILFindLastID for Win11 Explorer');
    assert.ok(helperSrc.includes('AllowSetForegroundWindow'), 'Windows reveal must allow Explorer foreground activation');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('chat file context menu preserves native handling outside chat or when disabled', () => {
  const { api, context, body } = makeMenuContext();
  for (const input of [
    { href: 'file:///home/user/notes.md', inConversation: false },
    { href: 'file://remote.example/share/notes.md' },
    { href: 'file:////remote.example/share/notes.md' },
    { href: 'file:///C:/notes%00.md' },
    { href: 'https://example.test/notes.md' },
  ]) {
    const event = contextEvent(input);
    api.onDocContextMenu(event);
    assert.equal(event.prevented, undefined);
  }
  context.cfg.fileLinkContextMenu = false;
  const event = contextEvent({ href: 'file:///home/user/notes.md' });
  api.onDocContextMenu(event);
  assert.equal(event.prevented, undefined);
  assert.equal(body.children.length, 0);
  assert.equal(cdp.sanitizeConfig({ fileLinkContextMenu: false }).fileLinkContextMenu, false);
  assert.equal(cdp.validateConfigSetting('fileLinkContextMenu', 'yes'), false);
});

test('chat file open and reveal actions dispatch only the selected local file URI', () => {
  const { api, context, body } = makeMenuContext();
  let request;
  context.window.__binding = (payload) => { request = JSON.parse(payload); };
  const event = contextEvent({ href: 'file:///home/user/notes.md' });
  api.onDocContextMenu(event);
  const buttons = body.children[0].children.filter((child) => child.tag === 'button');
  buttons[0].handlers.click(event);
  assert.equal(request.action, 'fileLinkAction');
  assert.equal(request.mode, 'open');
  assert.equal(request.uri, 'file:///home/user/notes.md');
  api.onDocContextMenu(contextEvent({ href: 'file:///home/user/notes.md' }));
  const revealButtons = body.children[0].children.filter((child) => child.tag === 'button');
  revealButtons[1].handlers.click(event);
  assert.equal(request.mode, 'reveal');
});

test('Windows explorer.exe /select fast reveal validates local paths, handles spaces/#L fragments, and rejects commas or symlinks', () => {
  const okFs = {
    lstatSync: () => ({ isSymbolicLink: () => false }),
  };
  const cmd = cdp.buildWindowsExplorerRevealCommand(
    'file:///d%3A/AGENT/workspace/AGENT%20UI/agy-claude-style/ui-runtime.js#L7512-L7517',
    { fsApi: okFs, env: { WINDIR: 'C:\\Windows' } }
  );
  assert.ok(cmd);
  assert.equal(cmd.bin, 'C:\\Windows\\explorer.exe');
  assert.deepEqual(cmd.args, ['/select,"D:\\AGENT\\workspace\\AGENT UI\\agy-claude-style\\ui-runtime.js"']);
  assert.equal(cmd.options.windowsVerbatimArguments, true);

  // Commas must fall back to SHOpenFolderAndSelectItems (return null here).
  assert.equal(
    cdp.buildWindowsExplorerRevealCommand('file:///C:/Temp/报告,1.pdf', { fsApi: okFs }),
    null
  );
  // Reserved device names, quotes, UNC paths, and symlinks must be rejected.
  for (const bad of [
    'file:///C:/Temp/CON.txt',
    'file:///C:/Temp/bad%22name.js',
    'file:////server/share/cdp.js',
    'file:///C:/Temp/trailing./cdp.js',
  ]) {
    assert.equal(cdp.buildWindowsExplorerRevealCommand(bad, { fsApi: okFs }), null);
  }
  const symlinkFs = {
    lstatSync: (p) => ({ isSymbolicLink: () => p.endsWith('link.js') }),
  };
  assert.equal(
    cdp.buildWindowsExplorerRevealCommand('file:///C:/Temp/link.js', { fsApi: symlinkFs }),
    null
  );
});

test('turning off file actions cancels pending timers and ignores late replies after re-enable', () => {
  const { api, context, body } = makeMenuContext();
  const cleared = [];
  Object.assign(context, { clearTimeout: t => cleared.push(t), lifecycleStarted: true, hydrateToolbarPluginIcons() {},
    applyRootAttrs() {}, refreshOpenEffortPopover() {}, refreshOpenPeriodicSelector() {}, runSync() {}, scheduleSync() {} });
  const methods = runtime.slice(runtime.indexOf('    onFileLinkActionResult(result)'), runtime.indexOf('    openPeriodicSelector(triggerBtn', runtime.indexOf('    onFileLinkActionResult(result)')));
  const refresh = runtime.slice(runtime.indexOf('  function refresh(next) {'), runtime.indexOf('  function destroy() {', runtime.indexOf('  function refresh(next) {')));
  const controller = vm.runInContext(refresh + '\n({' + methods + 'refreshConfig: refresh})', context);
  let request;
  context.window.__binding = p => { request = JSON.parse(p); };
  const event = contextEvent({ href: 'file:///home/user/notes.md' });
  api.onDocContextMenu(event);
  body.children[0].children.filter(c => c.tag === 'button')[0].handlers.click(event);
  controller.refreshConfig({ fileLinkContextMenu: false });
  assert.ok(cleared.length);
  controller.refreshConfig({ fileLinkContextMenu: true });
  controller.onFileLinkActionResult({ ...request, ok: true });
  assert.equal(body.children.length, 0);
});

test('all watcher implementations have the same document extension policy', () => {
  const native = readFileSync(new URL('../scripts/WindowsFileAction.cs', import.meta.url), 'utf8').split('Allowed =')[1].split('};')[0];
  const expected = [...cdp.SAFE_OPEN_FILE_EXTS].sort();
  assert.deepEqual([...native.matchAll(/"(\.[a-z0-9]+)"/g)].map(m => m[1]).sort(), expected);
});

test('chat file copy skips late toast and fallback after teardown', async () => {
  const { api, context, body } = makeMenuContext();
  let rejectCopy;
  context.navigator.clipboard.writeText = () => new Promise((_, reject) => { rejectCopy = reject; });
  const event = contextEvent({ href: 'file:///home/user/notes.md' });
  api.onDocContextMenu(event);
  body.children[0].children.filter((child) => child.tag === 'button')[2].handlers.click(event);
  context.destroyed = true;
  rejectCopy(new Error('clipboard unavailable'));
  await new Promise(setImmediate);
  assert.equal(body.children.length, 0);
});

test('Windows precompiled native file helper caches cleanly and rejects disallowed open extensions without PowerShell compile overhead', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agy-fast-helper-'));
  try {
    const exePath = await cdp.ensureWindowsFileActionExeAsync(dir);
    assert.ok(exePath && exePath.endsWith('.exe'));
    const script = path.join(dir, 'blocked.ps1');
    writeFileSync(script, 'Write-Output 1');
    const t0 = Date.now();
    const res = await cdp.openLocalFileActionAsync({
      mode: 'open',
      target: pathToFileURL(script).href,
      platform: 'win32',
      cacheDir: dir,
    });
    const elapsedMs = Date.now() - t0;
    assert.equal(res.ok, false);
    assert.ok(elapsedMs < 1500, `Cached native helper should reject quickly, took ${elapsedMs}ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('untrusted gestures, editable controls, malformed local URIs and unmarked fibers preserve native handling', () => {
  const f = makeMenuContext();
  const native = ev => { f.api.onDocContextMenu(ev); assert.equal(ev.prevented, undefined); };
  for (const uri of ['file://localhost/tmp/a', 'file:///tmp/%2e%2e/a', 'file:///a%2fb', 'file:///a%22b', 'file:///dir//f',
    'javascript:void(0)', 'file:///C:/CON.txt', 'file:///C:/x.md:$DATA', 'file:///C:/x%3f.md', 'file:///C:/x.',
    'file:///a#L0', 'file:///a#L1:C0', 'file:///a#L123456789', 'file:///a#L0-L3', 'file:///a?x', 'file:///' + 'a'.repeat(4096)]) {
    native(contextEvent({ href: uri }));
  }
  const target = contextEvent({ href: 'file:///home/test.md' }).target;
  native(eventFor(target, false));
  native(eventFor(fixtureEl(target, 'textarea', {})));
  const prose = fixtureEl(target.parentElement, 'span', {});
  prose.__reactFiber$test = { memoizedProps: { href: 'file:///home/test.md' } };
  native(eventFor(prose));
  const wrapper = fixtureEl(target.parentElement, 'span', {});
  const mention = fixtureEl(wrapper, 'bdi', { 'data-quotable-inline': 'true' });
  wrapper.__reactFiber$test = { memoizedProps: { node: { properties: { href: 'file:///tmp/t.md' } } } };
  assert.ok(openMenu(f, mention));
});

test('discovery needs a trusted hover/click; each chosen native file tool is a fixed ID and dispatches once', () => {
  const f = makeMenuContext(), calls = [];
  f.context.window.__binding = p => calls.push(JSON.parse(p));
  const uri = 'file:///home/notes.md#L24:C2';
  const menu = openMenu(f, contextEvent({ href: uri }).target);
  assert.equal(calls.length, 0);
  const branch = buttonFor(menu, 'Open With');
  branch.handlers.pointerenter({ isTrusted: false });
  assert.equal(calls.length, 0);
  branch.handlers.pointerenter({ isTrusted: true });
  pick(menu, 'Open With');
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].source, calls[0].mode, calls[0].uri], ['chat', 'list-tools', uri]);
  f.api.handleFileMenuResult({ ...calls[0], ok: true, tools: [{ id: 'cursor', label: '<svg onload=x>' },
    { id: 'cursor' }, { id: 'not-a-tool' }, { id: 'vscode' }] });
  assert.equal(menu.querySelectorAll('button').filter(b => labelOf(b) === 'Cursor').length, 1);
  assert.equal(buttonFor(menu, '<svg onload=x>'), undefined);
  assert.equal(buttonFor(menu, 'not-a-tool'), undefined);
  assert.ok(buttonFor(menu, 'VS Code'));
  assert.equal(menu.querySelectorAll('button').every(button => button.children[0].tag === 'svg'), true);
  const selected = pick(menu, 'Cursor', false);
  assert.equal(calls.length, 1);
  pick(menu, 'Cursor');
  selected.handlers.click(eventFor(selected)); // stale element must not repeat the launch
  assert.deepEqual([calls.length, calls[1].mode, calls[1].source, calls[1].toolId, calls[1].uri], [2, 'open-with', 'chat', 'cursor', uri]);

  const fileMenu = openMenu(f, contextEvent({ href: uri }).target);
  pick(fileMenu, 'Copy File Object');
  assert.equal(calls.at(-1).mode, 'copy-file');
  assert.equal(calls.at(-1).source, 'chat');
  assert.deepEqual(f.copied, [], 'must not substitute text copying');
  f.api.handleFileMenuResult({ ...calls.at(-1), ok: false, reason: 'unsupported-platform' });
  assert.equal(f.body.children.at(-1).textContent, 'Not supported on this platform');
});

const treeFixture = f => {
  const pane = fixtureEl(f.body, 'aside', { 'data-aux-pane-open': 'true' });
  const tree = fixtureEl(pane, 'div', { role: 'tree' });
  const row = fixtureEl(tree, 'div', { role: 'treeitem' });
  row.__reactFiber$test = { type: 'div', stateNode: row, return: { memoizedProps: { node: { type: 'file', path: '/home/me/notes #1.md' } } } };
  return { pane, tree, row };
};

test('right tree resolves only local row data under open aux tree; no guess, getter invocation or stale row action', async () => {
  const f = makeMenuContext(), calls = [];
  f.context.cfg = { ...f.context.cfg, fileLinkContextMenu: false, fileTreeContextMenu: true };
  f.context.window.__binding = p => calls.push(JSON.parse(p));
  const { pane, tree, row } = treeFixture(f);
  const child = fixtureEl(row, 'span', {});
  const menu = openMenu(f, child);
  assert.deepEqual(menu.querySelectorAll('button').map(labelOf), ['Show in folder', 'Copy Full Path', 'Open With', 'Copy File Object', 'Quote to Input']);
  pick(menu, 'Show in folder');
  assert.deepEqual([calls[0].source, calls[0].uri], ['tree', 'file:///home/me/notes%20%231.md']);
  pick(openMenu(f, row), 'Copy Full Path');
  await new Promise(setImmediate);
  assert.deepEqual(f.copied, ['/home/me/notes #1.md']);
  const parentProps = row.__reactFiber$test.return.memoizedProps;
  const stale = openMenu(f, row);
  parentProps.node.path = '/home/me/replacement.md';
  pick(stale, 'Copy File Object');
  assert.equal(calls.length, 1);
  const native = target => { const ev = eventFor(target); f.api.onDocContextMenu(ev); assert.equal(ev.prevented, undefined); };
  pane.setAttribute('data-aux-pane-open', 'false'); native(row); pane.setAttribute('data-aux-pane-open', 'true');
  const otherRow = fixtureEl(row, 'div', { role: 'treeitem' });
  otherRow.__reactFiber$test = { type: 'div', return: row.__reactFiber$test }; native(otherRow);
  const guessed = fixtureEl(tree, 'div', { role: 'treeitem', 'data-path': '/secret' }); native(guessed);
  let getterRuns = 0;
  parentProps.node = { type: 'folder', get path() { getterRuns++; return '/secret'; } };
  native(row); assert.equal(getterRuns, 0);
  parentProps.node = { type: 'folder', uri: 'file:///tmp/dir' };
  const discovery = openMenu(f, row); pick(discovery, 'Open With');
  const request = calls.at(-1);
  const before = f.context.cfg;
  f.context.cfg = { ...before, fileTreeContextMenu: false };
  f.api.refreshFileMenus(before);
  native(row);
  f.context.cfg = before;
  f.api.handleFileMenuResult({ ...request, ok: true, tools: [{ id: 'finder' }] });
  assert.equal(f.context.runtime.openFileMenu, null);
  assert.equal(buttonFor(discovery, 'Finder'), undefined);
});

test('a recycled tree row follows only the committed alternate and declines ambiguous metadata', () => {
  const f = makeMenuContext(), calls = [];
  f.context.cfg = { ...f.context.cfg, fileTreeContextMenu: true };
  f.context.window.__binding = p => calls.push(JSON.parse(p));
  const { row } = treeFixture(f), first = row.__reactFiber$test;
  const menu = openMenu(f, row);
  const root = { tag: 3, stateNode: {} };
  root.stateNode.current = root;
  first.return.return = { tag: 3, stateNode: root.stateNode };
  first.alternate = { stateNode: row, type: 'div',
    return: { memoizedProps: { node: { type: 'file', path: '/project/current.md' } }, return: root } };
  pick(menu, 'Show in folder');
  assert.equal(calls.length, 0);
  pick(openMenu(f, row), 'Show in folder');
  assert.equal(calls[0].uri, 'file:///project/current.md');
  root.stateNode.current = null;
  const event = eventFor(row);
  f.api.onDocContextMenu(event);
  assert.equal(event.prevented, undefined);
});

function pluginFixture(f) {
  const main = fixtureEl(f.body, 'main', {});
  fixtureEl(main, 'nav', { 'data-testid': 'plugins-tabs' });
  const card = fixtureEl(main, 'div', { 'data-testid': 'installed-plugin-card' });
  const plugin = { installed: true, installPath: '/home/x/.gemini/config/plugins/plug' };
  card.__reactFiber$test = { memoizedProps: { plugin } };
  const control = fixtureEl(card, 'button', { 'data-testid': 'plugin-enabled', role: 'switch', 'aria-checked': 'true' });
  let clicks = 0;
  control.click = () => { clicks++; control.setAttribute('aria-checked', control.getAttribute('aria-checked') === 'true' ? 'false' : 'true'); };
  return { card, plugin, control, clicks: () => clicks };
}

test('installed-card actions use exact path and native enable switch; stale, disabled and ambiguous cards fall through', async () => {
  const f = makeMenuContext(), calls = [];
  f.context.cfg = { ...f.context.cfg, fileLinkContextMenu: false, pluginCardContextMenu: true };
  f.context.window.__binding = p => calls.push(JSON.parse(p));
  const { card, plugin, control, clicks } = pluginFixture(f);
  const native = () => { const ev = eventFor(card); f.api.onDocContextMenu(ev); assert.equal(ev.prevented, undefined); };
  const menu = openMenu(f, card);
  assert.deepEqual(menu.querySelectorAll('button').map(labelOf), ['Open Plugin Folder', 'Copy Full Path', 'Disable']);
  pick(menu, 'Open Plugin Folder');
  assert.deepEqual([calls[0].source, calls[0].mode, calls[0].uri], ['plugin', 'open-plugin', 'file://' + plugin.installPath]);
  pick(openMenu(f, card), 'Copy Full Path');
  await new Promise(setImmediate);
  assert.deepEqual(f.copied, [plugin.installPath]);
  pick(openMenu(f, card), 'Disable'); assert.equal(clicks(), 1);
  const stale = openMenu(f, card); control.setAttribute('aria-checked', 'true');
  pick(stale, 'Enable'); assert.equal(clicks(), 1);
  control.setAttribute('aria-checked', 'false'); pick(openMenu(f, card), 'Enable'); assert.equal(clicks(), 2);
  plugin.installed = false; native(); plugin.installed = true;
  control.disabled = true; native(); control.disabled = false;
  const second = fixtureEl(card, 'button', { 'data-testid': 'plugin-enabled', role: 'switch', 'aria-checked': 'true' });
  native(); second.remove(); card.setAttribute('data-testid', 'marketplace-plugin-card'); native();
  assert.equal(calls.length, 1);
});

function composerFixture(view, draft = 'draft') {
  const box = fixtureEl(view, 'div', { 'data-testid': 'agent-input-box' });
  const ed = fixtureEl(box, 'div', { contenteditable: 'true', 'data-lexical-editor': 'true' });
  const model = { draft, updates: 0 };
  const root = {
    getTextContent: () => model.draft,
    selectEnd: () => ({ insertText(value) { model.draft += value; } }),
  };
  ed.__lexicalEditor = { _pendingEditorState: { _nodeMap: new Map([['root', root]]) }, update(fn) { model.updates++; fn(); } };
  return { box, ed, model };
}
function imageFixture(f) {
  const view = fixtureEl(f.body, 'div', { 'data-testid': 'conversation-view' });
  const message = fixtureEl(view, 'div', { 'data-testid': 'agent-response' });
  const img = fixtureEl(message, 'img', {});
  Object.assign(img, { src: 'https://images.test/photo.jpg?signature=SECRET#private', alt: 'My diagram', naturalWidth: 50, naturalHeight: 40, complete: true });
  return { view, message, img };
}

test('quote appends through the owning Lexical end selection; preserves drafts in other conversations and refuses composer swaps', () => {
  const f = makeMenuContext();
  const view = fixtureEl(f.body, 'div', { 'data-testid': 'conversation-view' });
  const link = fixtureEl(view, 'a', { href: 'file:///home/x/sample%20page.md#L3:9' });
  const own = composerFixture(view);
  const other = composerFixture(fixtureEl(f.body, 'div', { 'data-testid': 'conversation-view' }));
  pick(openMenu(f, link), 'Quote to Input');
  assert.equal(own.model.draft, 'draft @/home/x/sample page.md'); assert.equal(own.model.updates, 1);
  assert.equal(other.model.draft, 'draft');
  const stale = openMenu(f, link);
  own.box.remove();
  const replacement = composerFixture(view, 'next');
  pick(stale, 'Quote to Input');
  assert.equal(replacement.model.draft, 'next');
  replacement.ed._agCsComposing = true;
  pick(openMenu(f, link), 'Quote to Input'); assert.equal(replacement.model.updates, 0);
  f.context.cfg.fileTreeContextMenu = true;
  const { row } = treeFixture(f);
  pick(openMenu(f, row), 'Quote to Input'); // two visible primary composers is ambiguous
  assert.equal(replacement.model.updates, 0); assert.equal(other.model.updates, 0);
});

test('image menu scopes both message roles; no reads on context or quote; blob/data quotes never leak raw payloads', () => {
  const f = makeMenuContext(); const { img, message, view } = imageFixture(f);
  const native = target => { const ev = eventFor(target); f.api.onDocContextMenu(ev); assert.equal(ev.prevented, undefined); };
  native(img); f.context.cfg.imageContextMenu = true;
  const own = composerFixture(view);
  assert.deepEqual(openMenu(f, img).querySelectorAll('button').map(labelOf), ['Quote to Input', 'Copy PNG', 'Save As']);
  pick(f.context.runtime.openFileMenu, 'Quote to Input');
  assert.equal(own.model.draft, 'draft https://images.test/photo.jpg');
  message.setAttribute('data-testid', 'user-message-bubble'); img.src = 'data:image/png;base64,AAAA';
  pick(openMenu(f, img), 'Quote to Input');
  assert.ok(own.model.draft.endsWith('[Image 1: My diagram]'));
  assert.doesNotMatch(own.model.draft, /AAAA|base64|signature|SECRET/);
  message.setAttribute('data-testid', 'toolbar'); native(img);
  message.setAttribute('data-testid', 'agent-response'); img.src = 'javascript:bad()'; native(img);
  const composerImg = fixtureEl(own.ed, 'img', {}); composerImg.src = 'file:///tmp/test.png'; native(composerImg);
});

test('explicit image actions copy/save a displayed PNG without network access; refuse tainted, oversized and stale targets', async () => {
  const f = makeMenuContext(); f.context.cfg.imageContextMenu = true;
  const { img } = imageFixture(f);
  const writes = [], downloads = [], revoked = [];
  let draws = 0, tainted = false, complete = null, immediate = true;
  const png = { type: 'image/png' };
  Object.assign(f.context, { fetch: assert.fail, ClipboardItem: class { constructor(types) { this.types = types; } },
    URL: class extends URL { static createObjectURL(val) { assert.equal(val, png); return 'blob:fixture'; } static revokeObjectURL(url) { revoked.push(url); } },
  });
  f.context.navigator.clipboard.write = async items => { writes.push(await items[0].types['image/png']); };
  f.context.document.createElement = tag => {
    if (tag === 'canvas') return { getContext: () => ({ drawImage(el) { assert.equal(el, img); draws++; } }),
      toBlob(cb, mime) { assert.equal(mime, 'image/png'); if (tainted) throw Error('SecurityError'); if (immediate) cb(png); else complete = cb; } };
    const n = element(tag);
    if (tag === 'a') n.click = () => downloads.push([n.href, n.download]);
    return n;
  };
  const menu = openMenu(f, img);
  assert.equal(draws, 0);
  pick(menu, 'Copy PNG'); await new Promise(setImmediate);
  assert.deepEqual(writes, [png]);
  pick(openMenu(f, img), 'Save As'); await new Promise(setImmediate);
  assert.deepEqual(downloads, [['blob:fixture', 'My diagram.png']]);
  tainted = true; pick(openMenu(f, img), 'Save As'); await new Promise(setImmediate);
  assert.equal(downloads.length, 1);
  tainted = false; img.naturalWidth = 20000; pick(openMenu(f, img), 'Copy PNG'); await new Promise(setImmediate);
  assert.equal(writes.length, 1); assert.equal(draws, 3);
  img.naturalWidth = 64; immediate = false;
  pick(openMenu(f, img), 'Save As');
  const old = f.context.cfg;
  f.context.cfg = { ...old, imageContextMenu: false };
  f.api.refreshFileMenus(old);
  f.context.cfg = old;
  complete(png); await new Promise(setImmediate);
  assert.deepEqual(revoked, ['blob:fixture']);
  assert.equal(downloads.length, 1);
  assert.equal(f.body.querySelector('[role="status"]'), null);
});
