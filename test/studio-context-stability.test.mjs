import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { queryHostSideQuestions } from '../sidecars/studio/server/cdp-bridge.mjs';
import { getConversationInspectorApi } from '../sidecars/studio/server/workspace-inspector.mjs';

const A = 'aaaaaaaa-1111', B = 'bbbbbbbb-2222';
const noop = () => {};
const ok = data => ({ ok: true, json: async () => data });

test('unscoped CDP reads use the focused window, never the window with the busiest side questions', async () => {
  const hosts = [
    { focused: false, snap: { ok: true, conversationId: B, items: ['swarm'] } },
    { focused: true, snap: { ok: true, conversationId: A, items: [] } },
  ];
  const client = {
    readActivePorts: () => [1], isAntigravityPageTarget: () => true,
    listPages: async () => hosts.map((_, i) => ({ webSocketDebuggerUrl: String(i) })),
    CdpSession: { connect: async id => ({
      close: noop, evaluate: expr => vm.runInNewContext(expr, {
        document: { hasFocus: () => hosts[id].focused },
        window: { __agClaudeStudio: { getSideQuestionsState: () => hosts[id].snap } },
      }),
    }) },
  };
  const read = () => queryHostSideQuestions('', { cdpClient: client });
  assert.equal((await read()).conversationId, A);
  hosts[1].snap = { ok: true, conversationId: '', unbound: true, items: [] };
  assert.equal((await read()).unbound, true);
  hosts[1].focused = false;
  assert.equal((await read()).ok, false, 'ambiguous windows must not elect any background chat');
});

test('inspector never elects a running root; distinguishes a confirmed empty history from a failed or partial read', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-context-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const background = { status: 'RUNNING', stepCount: 31 };
  let summary, gm;
  const requested = [];
  const read = conversationId => getConversationInspectorApi({
    conversationId, appDataDir: dir, configDir: dir, allowCdpActiveLookup: false,
    env: { ANTIGRAVITY_LS_ADDRESS: 'fixture', ANTIGRAVITY_CSRF_TOKEN: 'fixture' },
    fetchFn: async (url, init) => {
      if (url.endsWith('GetAllCascadeTrajectories')) {
        return ok({ trajectorySummaries: { [B]: background, ...(summary ? { [A]: summary } : {}) } });
      }
      requested.push(JSON.parse(init.body).cascadeId);
      return gm === null ? { ok: false, status: 503 } : ok({ generatorMetadata: gm });
    },
  });
  assert.equal((await read('')).conversationId, '');
  assert.deepEqual(requested, []);
  gm = [];
  const absent = await read(A);
  assert.equal(absent.conversationId, A);
  assert.equal(absent.workspaceKnown, false);
  assert.equal(absent.contextEmpty, false);
  summary = { status: 'IDLE', stepCount: 0 };
  gm = null;
  assert.equal((await read(A)).contextEmpty, false, 'a failed GM request is never empty');
  gm = [];
  assert.equal((await read(A)).contextEmpty, true);
  summary.status = 'RUNNING';
  assert.equal((await read(A)).contextEmpty, false);
  const shell = { chatModel: { usage: {}, chatStartMetadata: { contextWindowMetadata: { maxContextTokens: 1000 } } } };
  gm = [shell];
  assert.equal((await read(A)).context.available, false);
  gm.unshift({ chatModel: { usage: { inputTokens: 107 } } });
  assert.equal((await read(A)).context.usedTokens, 107);
  assert.ok(requested.every(id => id === A));
});

const uiSource = file => readFileSync(new URL('../sidecars/studio/ui/scripts/' + file, import.meta.url), 'utf8');
function uiFixture() {
  const events = {}, calls = [], nodes = new Map();
  let reads = 0;
  function node() {
    return {
      children: [], style: {}, classList: { remove: noop }, addEventListener: noop, setAttribute: noop,
      set innerHTML(_) { this.children = []; this.writes = (this.writes || 0) + 1; },
      appendChild(el) { this.children.push(el); },
    };
  }
  for (const id of ['cd-ctx-bar', 'cd-ctx-rows', 'cd-ctx-ratio', 'cd-mcp-count', 'cd-env-ws-row', 'cd-env-ws-name']) nodes.set(id, node());
  const window = {
    location: { search: '?conversationId=' + A, origin: 'http://localhost' },
    parent: {}, innerWidth: 320, innerHeight: 700, addEventListener(type, fn) { events[type] = fn; },
  };
  const ctx = vm.createContext({
    URLSearchParams, window,
    document: { addEventListener: noop, getElementById: id => nodes.get(id), createElement: node },
    activeTab: 'tools', currentConfig: { language: 'en' }, liveTasksState: { running: [] },
    setInterval: noop, clearTimeout: noop, setTimeout: noop,
    renderStaticChrome: noop, renderNotifySection: noop, renderLiveTasksCard: noop,
    renderScriptsCard: noop, refreshStatus: noop, checkUpdateSilently: noop, loadNotifyConfig: noop,
    loadAiTranslateConfig: noop, loadScripts: noop, loadLiveTasks: () => { reads++; },
    apiFetch: (_path, { body }) => new Promise((resolve, reject) => calls.push({ id: JSON.parse(body).conversationId, resolve, reject })),
  });
  vm.runInContext(uiSource('tabs.js') + '\n' + uiSource('inspector.js'), ctx);
  const run = code => vm.runInContext(code, ctx);
  const select = id => events.message({ source: window.parent, origin: window.location.origin,
    data: { type: 'ag-cs:active-conversation', conversationId: id, unbound: !id } });
  const start = () => run('loadConversationInspector()');
  const poll = async data => {
    const p = start();
    await Promise.resolve();
    const req = calls.at(-1);
    if (data instanceof Error) req.reject(data); else req.resolve(ok(data));
    await p;
  };
  run("activeTab = 'chat'");
  return { calls, nodes, run, select, start, poll, liveReads: () => reads };
}
function snapshot(id, tokens = 20) {
  return { ok: true, available: true, workspaceKnown: true, conversationId: id,
    context: { available: true, maxTokens: 100, usedTokens: tokens, usedPct: tokens, freeTokens: 100 - tokens,
      freePct: 100 - tokens, segments: [{ key: 'messages', tokens, pct: tokens }] },
    environment: { workspaceName: 'work-' + id, fullPath: '/work/' + id }, mcpTools: [{ name: 'build', server: 'test' }],
  };
}

test('unchanged and transient same-chat polls keep the actual Context nodes; real changes and confirmed empty still render', async () => {
  const { poll, nodes, run } = uiFixture();
  const rows = nodes.get('cd-ctx-rows'), ratio = nodes.get('cd-ctx-ratio');
  const data = snapshot(A);
  await poll(data);
  const child = rows.children[0], writes = rows.writes;
  await poll({ ...data, checkedAt: 'later', title: 'new summary', stepCount: 99,
    context: Object.fromEntries(Object.entries(data.context).reverse()) });
  run('renderConversationInspector()'); // also called by the independent status poll
  await poll(new Error('temporarily offline'));
  await poll({ ...data, available: false, context: null });
  await poll({ ...data, workspaceKnown: false, context: { available: false }, environment: {} });
  await poll({ ok: true, conversationId: A }); // partial envelope: missing arrays aren't zero counts
  await poll(snapshot(B, 65)); // mislabelled reply to A
  assert.equal(rows.children[0], child);
  assert.equal(rows.writes, writes);
  assert.equal(nodes.get('cd-env-ws-name').textContent, 'work-' + A);
  await poll(snapshot(A, 35));
  assert.equal(ratio.textContent, '35 / 100');
  assert.notEqual(rows.children[0], child);
  run("currentConfig.language = 'zh-CN'; renderConversationInspector()");
  assert.equal(rows.children[0].children[0].children[1].textContent, '对话消息');
  await poll({ ...data, context: { available: false }, contextEmpty: true });
  assert.equal(rows.children.length, 0);
  assert.equal(ratio.textContent, '暂无上下文数据');
});

test('A → B → A invalidates late reads even with matching ID; a genuine switch/unbind never paints old data', async () => {
  const { calls, nodes, run, poll, select, start, liveReads } = uiFixture();
  const ratio = nodes.get('cd-ctx-ratio');
  await poll(snapshot(A));
  const p = start();
  await Promise.resolve();
  const old = calls.at(-1);
  select(B);
  assert.equal(ratio.textContent, '…');
  assert.equal(nodes.get('cd-env-ws-row').hidden, true);
  select(A);
  old.resolve(ok(snapshot(A, 89)));
  await new Promise(setImmediate);
  assert.equal(ratio.textContent, '…');
  assert.equal(calls.at(-1).id, A);
  calls.at(-1).resolve(ok(snapshot(A, 40)));
  await p;
  assert.equal(ratio.textContent, '40 / 100');
  const count = calls.length, liveCount = liveReads();
  run("setActiveTab('chat')");
  assert.equal(calls.length, count);
  assert.equal(liveReads(), liveCount);
  select(B);
  await poll({ ...snapshot(B), context: { available: false }, contextEmpty: false });
  assert.equal(ratio.textContent, '…', 'a first partial read is not a confirmed empty context');
  const pending = start();
  await Promise.resolve();
  select('');
  calls.at(-1).resolve(ok(snapshot(B)));
  await pending;
  assert.equal(ratio.textContent, 'No context data yet');
  assert.equal(nodes.get('cd-mcp-count').textContent, '0');
});
