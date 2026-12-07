import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ai from '../src/ai-translate-core.js';
import cdp from '../src/cdp.js';
import { getAiTranslateConfigApi as read, saveAiTranslateConfigApi as save, testAiTranslateApi as probe } from '../sidecars/studio/server/integrations.mjs';

const custom = { provider: 'openai-compatible', openaiBaseUrl: 'http://127.0.0.1:8000/v1/', openaiModel: 'Index-Translate' };
const dummy = 'fixture-only-custom-credential';
const env = { GEMINI_API_KEY: 'fixture-only-gemini-credential' };

function context(t) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio-openai-test-')));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  ai.clearTranslateCache();
  return { dataDir, env, language: 'en' };
}

const answer = (content = 'Fixture output') => Response.json({ choices: [{ message: { content } }] });
function capture(calls, respond = () => answer()) {
  return async (url, init) => { calls.push({ url, init }); return respond(url, init); };
}

test('keyless local/custom test builds one chat request with the selected model and never borrows a Google key', async (t) => {
  const ctx = context(t);
  assert.equal(read(ctx).config.provider, 'ai-studio');
  const calls = [];
  const fetchImpl = capture(calls);
  for (const [base, expected] of [
    ['http://127.0.0.1:8000/v1///', 'http://127.0.0.1:8000/v1/chat/completions'],
    ['http://localhost:11434', 'http://localhost:11434/v1/chat/completions'],
    ['http://[::1]:8000/v1/chat/completions/', 'http://[::1]:8000/v1/chat/completions'],
    ['http://192.168.1.9:9000/api/v1', 'http://192.168.1.9:9000/api/v1/chat/completions'],
    ['https://example.invalid/proxy/v1', 'https://example.invalid/proxy/v1/chat/completions'],
  ]) {
    const result = await probe({ ...custom, openaiBaseUrl: base, customPrompt: 'Keep paths unchanged.' }, { ...ctx, fetchImpl });
    assert.equal(result.ok, true);
    assert.equal(result.provider, custom.provider);
    assert.equal(result.modelUsed, custom.openaiModel);
    const { url, init } = calls.at(-1);
    assert.equal(url, expected);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.deepEqual(Object.keys(init.headers), ['Content-Type']);
    const body = JSON.parse(init.body);
    assert.equal(body.model, custom.openaiModel);
    assert.equal(body.messages.length, 1);
    assert.equal(body.messages[0].role, 'user');
    assert.match(body.messages[0].content, /English/);
    assert.match(body.messages[0].content, /Keep paths unchanged/);
  }
  assert.equal(calls.length, 5);
  assert.equal(read(ctx).config.provider, 'ai-studio', 'testing must not save the draft');
});

test('private keys are scoped to provider and normalized endpoint on test, save and clear', async (t) => {
  const ctx = context(t);
  const studioCredential = 'fixture-only-saved-studio';
  save({ apiKey: studioCredential }, ctx);
  const saved = save({ ...custom, openaiApiKey: dummy, openaiModel: 'org/model:latest' }, ctx);
  assert.equal(saved.ok, true);
  assert.equal(saved.config.hasEnvKey, false);
  assert.equal(saved.config.hasKey, true);
  assert.equal(saved.config.keyMasked, ai.maskApiKey(dummy));
  for (const result of [saved, read(ctx)]) {
    const publicJson = JSON.stringify(result);
    assert.ok(!publicJson.includes(dummy) && !publicJson.includes(studioCredential));
    assert.ok(!Object.hasOwn(result.config, 'openaiApiKey') && !Object.hasOwn(result.config, 'apiKey'));
  }
  const calls = [];
  const fetchImpl = capture(calls, () => answer(`Fixture output containing ${dummy}`));
  const opts = { ...ctx, fetchImpl };
  // Equivalent base/full URL preserves auth; connection tests bypass cached fixture output.
  for (let i = 0; i < 2; i++) {
    const r = await probe({ openaiBaseUrl: 'http://127.0.0.1:8000/v1/chat/completions/', openaiApiKey: '' }, opts);
    assert.equal(r.sampleTranslated, 'Fixture output containing [REDACTED]');
    const { init } = calls.at(-1);
    assert.equal(init.headers.Authorization, `Bearer ${dummy}`);
    assert.equal(JSON.parse(init.body).model, 'org/model:latest');
    assert.ok(!init.body.includes(dummy));
  }
  assert.equal(calls.length, 2);
  const other = 'https://other.invalid/v1';
  const privateFile = join(ctx.dataDir, 'ai-translate.json');
  const before = readFileSync(privateFile, 'utf8');
  await probe({ openaiBaseUrl: other }, { ...ctx, fetchImpl: capture(calls) });
  assert.ok(!Object.hasOwn(calls.at(-1).init.headers, 'Authorization'));
  assert.equal(readFileSync(privateFile, 'utf8'), before);
  assert.equal(save({ openaiBaseUrl: other }, ctx).config.hasKey, false);
  save({ openaiApiKey: dummy }, ctx);
  save({ provider: 'ai-studio' }, ctx);
  const trial = await probe({ ...custom, clearKey: true }, { ...ctx, fetchImpl: capture(calls) });
  assert.equal(trial.provider, custom.provider);
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:8000/v1/chat/completions');
  assert.ok(!Object.hasOwn(calls.at(-1).init.headers, 'Authorization'));
  const cleared = save({ provider: custom.provider, clearKey: true }, ctx);
  assert.equal(cleared.config.provider, 'ai-studio', 'clear action must not change active provider');
  assert.equal(cleared.config.hasKey, true);
  assert.equal(cleared.config.keyMasked, ai.maskApiKey(studioCredential));
  assert.equal(cleared.config.openaiKeyMasked, '');
});

test('unsafe, credential-bearing, empty or invalid drafts fail without network or writes', async (t) => {
  const ctx = context(t);
  const calls = [];
  const fetchImpl = capture(calls);
  for (const base of [
    '', 'file:///tmp/sample', 'javascript:void(0)', 'ftp://localhost/v1', 'https:///path',
    'http://example.invalid/v1', 'http://192.168.1.5.example.invalid/',
    'http://169.254.169.254/', 'http://172.32.0.1/', 'http://localhost@other.invalid/v1',
    'https://name:not-a-key@example.invalid/v1', 'https://example.invalid/v1?token=fixture',
    'https://example.invalid/v1#fixture', 'https://example.invalid/v1?', 'https://example.invalid/v1#',
  ]) {
    const draft = { ...custom, openaiBaseUrl: base, openaiApiKey: dummy };
    assert.equal(save(draft, ctx).error, 'invalid_openai_endpoint', base);
    assert.equal((await probe(draft, { ...ctx, fetchImpl })).error, 'invalid_openai_endpoint', base);
  }
  for (const model of ['', 'bad\nmodel', 'x'.repeat(257)]) {
    assert.equal((await probe({ ...custom, openaiModel: model }, { ...ctx, fetchImpl })).error, 'invalid_openai_model');
  }
  assert.equal((await probe({ provider: 'unknown' }, { ...ctx, fetchImpl })).error, 'invalid_provider');
  assert.equal(read(ctx).config.provider, 'ai-studio');
  writeFileSync(join(ctx.dataDir, 'ai-translate.json'), '{broken json');
  const result = await ai.translateText({ text: 'fixture', pluginDataDir: ctx.dataDir, env, fetchImpl });
  assert.equal(result.error, 'invalid_translate_config');
  assert.equal(calls.length, 0);
});

test('custom errors, rejected redirects and oversized or malformed replies never fall through to another provider', async (t) => {
  const ctx = context(t);
  const calls = [];
  for (const [respond, expected] of [
    [() => new Response(dummy, { status: 401 }), 'http_401'],
    [() => new Response(null, { status: 307, headers: { Location: 'https://other.invalid/' } }), 'http_307'],
    [() => { throw new Error(dummy); }, 'network_error'],
    [() => new Response('!'), 'invalid_response'],
    [() => answer('x'.repeat(600 * 1024)), 'invalid_response'],
    [() => Response.json({ choices: [{ message: { reasoning_content: 'not an answer' } }] }), 'empty_response'],
  ]) {
    const count = calls.length;
    const result = await probe({ ...custom, openaiApiKey: dummy }, { ...ctx, fetchImpl: capture(calls, respond) });
    assert.equal(result.ok, false);
    assert.equal(result.error, expected);
    assert.ok(!JSON.stringify(result).includes(dummy));
    assert.equal(calls.length, count + 1);
    assert.equal(calls.at(-1).url, 'http://127.0.0.1:8000/v1/chat/completions');
    assert.equal(calls.at(-1).init.redirect, 'error');
  }
});

test('timeout covers a slow response body, not just headers', async (t) => {
  const ctx = context(t);
  const hold = setTimeout(() => {}, 3000); // keep the mocked transport alive for the abort signal
  t.after(() => clearTimeout(hold));
  let attempts = 0;
  const result = await ai.translateText({
    text: 'fixture', pluginDataDir: ctx.dataDir, env, configOverride: custom, timeoutMs: 500,
    fetchImpl: async (_url, { signal }) => {
      attempts++;
      return new Response(new ReadableStream({
        start(controller) { signal.addEventListener('abort', () => controller.error(signal.reason), { once: true }); },
      }));
    },
  });
  assert.equal(result.error, 'timeout');
  assert.equal(attempts, 1);
});

test('cache separates providers, bearer credentials and destinations; CDP payloads exclude private settings', async (t) => {
  const ctx = context(t);
  const calls = [];
  const opts = { text: 'cache fixture', pluginDataDir: ctx.dataDir, env, fetchImpl: capture(calls) };
  for (const [draft, hit] of [
    [custom, false], [custom, true], [{ ...custom, openaiApiKey: dummy }, false],
    [{ ...custom, openaiBaseUrl: 'https://other.invalid/v1' }, false],
  ]) {
    const r = await ai.translateText({ ...opts, configOverride: draft });
    assert.equal(r.ok, true);
    assert.equal(r.cached, hit);
  }
  const studio = await ai.translateText({ ...opts, configOverride: { model: custom.openaiModel },
    fetchImpl: capture(calls, () => Response.json({ candidates: [{ content: { parts: [{ text: 'Studio fixture' }] } }] })) });
  assert.equal(studio.provider, 'ai-studio');
  assert.equal(studio.cached, false);
  assert.equal(calls.length, 4);

  const cfg = { ...cdp.DEFAULT_CONFIG, ...custom, openaiApiKey: dummy, apiKey: env.GEMINI_API_KEY };
  for (const payload of [JSON.stringify(cdp.sanitizeConfig(cfg)), cdp.buildInjectExpression(cfg), cdp.buildConfigScriptExpression(cfg)]) {
    assert.ok(!payload.includes(dummy) && !payload.includes(env.GEMINI_API_KEY));
    assert.ok(!payload.includes(custom.openaiBaseUrl));
  }
});

test('both watcher modes share the strict translation bridge; only a trusted enabled context may use the locally saved endpoint', async (t) => {
  const { handleThoughtTranslateBinding } = await import('../src/inject.js');
  const ctx = context(t);
  save({ ...custom, openaiApiKey: dummy }, ctx);
  let enabled = true;
  const host = { PLUGIN_DATA_DIR: ctx.dataDir, readConfig: () => ({ thoughtTranslate: enabled }), isThoughtTranslateAllowed: cdp.isThoughtTranslateAllowed };
  const replies = [];
  const calls = [];
  t.mock.method(globalThis, 'fetch', capture(calls));
  let renderUrl = 'file:///app/workbench.html';
  const session = { send: async (method, { expression, uniqueContextId }) => {
    assert.equal(method, 'Runtime.evaluate');
    assert.equal(uniqueContextId, 'synthetic-world-1');
    const value = vm.runInNewContext(expression, {
      location: { href: renderUrl }, window: { __agClaudeStudio: { onAiTranslateResult(fields) {
        replies.push(JSON.parse(JSON.stringify(fields)));
      } } },
    });
    return { result: { value } };
  } };
  const msg = { requestId: 'sample', action: 'translateText', text: 'mock source', openaiBaseUrl: 'https://other.invalid/v1', openaiApiKey: 'ignored' };
  const check = async (contextId, strict) => { assert.equal(strict, true); return contextId === 1; };
  let token = 'synthetic-world-1';
  check.contextToken = id => id === 1 ? token : null;
  const frame = { id: 'main', loaderId: 'document-1', url: 'file:///app/workbench.html' };
  check.documentFor = async (id, strict) => await check(id, strict) ? frame : null;
  await handleThoughtTranslateBinding(session, msg, check, 2, host);
  assert.equal(replies.length, 0);
  assert.equal(calls.length, 0);
  renderUrl += '#settings';
  await handleThoughtTranslateBinding(session, msg, check, 1, host);
  assert.equal(replies.length, 0);
  assert.equal(calls.length, 0, 'no provider call without a current-route acknowledgement');
  renderUrl = frame.url;
  enabled = false;
  await handleThoughtTranslateBinding(session, msg, check, 1, host);
  assert.equal(replies.pop().error, 'thought_translate_disabled');
  assert.equal(calls.length, 0);
  enabled = true;
  await handleThoughtTranslateBinding(session, msg, check, 1, host);
  assert.deepEqual(replies[0], { requestId: 'sample', ack: true });
  assert.equal(replies[1].provider, custom.provider);
  assert.equal(replies[1].translatedText, 'Fixture output');
  assert.ok(!JSON.stringify(replies).includes(dummy));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:8000/v1/chat/completions');


  // A normal host navigation may reuse the numeric ID while a pending request
  // completes. No translated payload is posted after the originating world leaves.
  replies.length = 0;
  let fetchStarted;
  const started = new Promise(resolve => { fetchStarted = resolve; });
  let resolveResponse;
  const pending = new Promise(resolve => { resolveResponse = resolve; });
  globalThis.fetch = async () => { fetchStarted(); return pending; };
  const old = handleThoughtTranslateBinding(session, { ...msg, text: 'pending benign sample', force: true }, check, 1, host);
  await started;
  token = 'synthetic-world-2';
  resolveResponse(answer('late fixture'));
  await old;
  assert.deepEqual(replies, [{ requestId: 'sample', ack: true }]);
});

test('translation context token is scoped to the current default CDP world', async () => {
  const callbacks = new Map();
  const url = 'file:///app/workbench.html';
  const verify = cdp.trackBindingSource({
    on: (name, handler) => callbacks.set(name, handler),
    send: async () => ({ frameTree: { frame: { id: 'fixture-main', url } } }),
  }, { type: 'page', url, title: 'Antigravity' });
  const add = context => callbacks.get('Runtime.executionContextCreated')({ context });
  add({ id: 7, uniqueId: 'fixture-main-A', auxData: { isDefault: true, frameId: 'fixture-main' } });
  add({ id: 8, uniqueId: 'fixture-isolated', auxData: { isDefault: false, frameId: 'fixture-main' } });
  assert.equal(verify.contextToken(7), 'fixture-main-A');
  assert.equal(verify.contextToken(8), null);
  callbacks.get('Runtime.executionContextDestroyed')({ executionContextId: 7 });
  assert.equal(verify.contextToken(7), null);
  add({ id: 7, uniqueId: 'fixture-main-B', auxData: { isDefault: true, frameId: 'fixture-main' } });
  assert.equal(verify.contextToken(7), 'fixture-main-B');
  callbacks.get('Runtime.executionContextsCleared')();
  assert.equal(verify.contextToken(7), null);
});
