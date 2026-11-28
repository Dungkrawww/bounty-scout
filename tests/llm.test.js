'use strict';
// Unit tests for src/llm.js — stubbed global fetch, no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProviders, maxTokens, chat } from '../src/llm.js';

function jsonResponse(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(obj),
  };
}

function stubFetch(handler) {
  const orig = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = orig;
  };
}

const VALID = {
  choices: [{ message: { content: '[{"id":"p1","score":5,"confidence":0.8,"reasons":[],"flags":[]}]' } }],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
};

test('maxTokens: default 1024 (raised from 512 in §8), env override, clamp <200', () => {
  assert.equal(maxTokens({}), 1024);
  assert.equal(maxTokens({ LLM_MAX_TOKENS: '2048' }), 2048);
  assert.equal(maxTokens({ LLM_MAX_TOKENS: '100' }), 200);
  assert.equal(maxTokens({ LLM_MAX_TOKENS: 'abc' }), 200);
});

test('buildProviders: groq + built-in pollinations last; configured pollinations is not duplicated', () => {
  const def = buildProviders({});
  assert.deepEqual(def.map((p) => p.name), ['groq', 'pollinations']);
  assert.equal(def[1].baseUrl, 'https://text.pollinations.ai/openai');
  assert.equal(def[1].apiKey, '');

  const configured = buildProviders({
    LLM_FALLBACK_2_BASE_URL: 'https://text.pollinations.ai/openai',
    LLM_FALLBACK_2_MODEL: 'openai',
  });
  assert.deepEqual(configured.map((p) => p.name), ['groq', 'pollinations']);
  assert.equal(configured.filter((p) => p.name === 'pollinations').length, 1);

  const withGemini = buildProviders({
    LLM_FALLBACK_1_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    LLM_FALLBACK_1_API_KEY: 'k',
  });
  assert.deepEqual(withGemini.map((p) => p.name), ['groq', 'gemini', 'pollinations']);
});

test('chat: empty Groq reply falls through to built-in Pollinations (no throw, no UNSCORED)', async (t) => {
  const seen = [];
  const restore = stubFetch(async (url) => {
    seen.push(String(url));
    if (String(url).includes('groq')) {
      return jsonResponse({
        choices: [{ message: { content: '' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }
    return jsonResponse(VALID);
  });
  t.after(restore);
  const result = await chat([{ role: 'user', content: 'score' }], { env: {}, backoffMs: 0 });
  assert.equal(result.provider, 'pollinations');
  assert.match(result.content, /"score":5/);
  assert.ok(seen.some((u) => u.includes('groq')));
  assert.ok(seen.some((u) => u.includes('pollinations')));
});

test('chat: Groq 429 retries once on the same provider, then succeeds', async (t) => {
  let groqCalls = 0;
  const restore = stubFetch(async (url) => {
    if (String(url).includes('groq')) {
      groqCalls += 1;
      if (groqCalls === 1) return jsonResponse({ error: { message: 'rate limited' } }, 429);
      return jsonResponse(VALID);
    }
    return jsonResponse(VALID);
  });
  t.after(restore);
  const result = await chat([{ role: 'user', content: 'score' }], { env: {}, backoffMs: 0 });
  assert.equal(result.provider, 'groq');
  assert.equal(groqCalls, 2);
});

test('chat: all providers failing throws instead of returning a guess', async (t) => {
  const restore = stubFetch(async () => jsonResponse({ error: { message: 'boom' } }, 500));
  t.after(restore);
  await assert.rejects(
    () => chat([{ role: 'user', content: 'score' }], { env: {}, backoffMs: 0 }),
    /all LLM providers failed/,
  );
});
