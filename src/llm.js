'use strict';
// Bounty Scout — provider-agnostic LLM client.
// Primary: Groq gpt-oss-120b (reasoning model: max_tokens MUST be >= 200,
// below that it returns an empty reply). Fallbacks: Gemini, then
// Pollinations. All requests carry a browser User-Agent: the default
// urllib UA is blocked by Cloudflare on api.groq.com.
//
// Flakiness fix (Day 1 §8, 29 Nov 2026): gpt-oss-120b returned an empty
// reply on 1 of 3 batch calls at max_tokens 512 (run 20261129-010424 —
// 5 programs went UNSCORED); the same batch scored fine at 1024. So the
// default max_tokens is now 1024, and Pollinations is built in as the last
// provider even when no LLM_FALLBACK_2_* is configured — an empty Groq
// reply falls through to it automatically instead of failing the batch.
// A configured LLM_FALLBACK_2_* always wins over the built-in one.
//
// Configuration is environment-only (see .env.example). No key is ever
// logged or written to a trace.

export const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const MIN_MAX_TOKENS = 200;
const RETRY_BACKOFF_MS = 60_000;

export function buildProviders(env = process.env) {
  const providers = [];
  const primary = {
    name: 'groq',
    baseUrl: (env.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    apiKey: env.LLM_API_KEY || '',
    model: env.LLM_MODEL || 'openai/gpt-oss-120b',
  };
  providers.push(primary);
  for (const n of [1, 2]) {
    const base = env[`LLM_FALLBACK_${n}_BASE_URL`];
    if (!base) continue;
    providers.push({
      name: n === 1 ? 'gemini' : 'pollinations',
      baseUrl: base.replace(/\/$/, ''),
      apiKey: env[`LLM_FALLBACK_${n}_API_KEY`] || '',
      model: env[`LLM_FALLBACK_${n}_MODEL`] || 'openai',
    });
  }
  // Built-in last resort (no key needed): Pollinations' OpenAI-compatible
  // endpoint. Only appended when no Pollinations provider is configured —
  // a configured one is never duplicated.
  if (!providers.some((p) => p.baseUrl.includes('pollinations'))) {
    providers.push({
      name: 'pollinations',
      baseUrl: 'https://text.pollinations.ai/openai',
      apiKey: '',
      model: 'openai',
    });
  }
  return providers;
}

export function maxTokens(env = process.env) {
  const n = parseInt(env.LLM_MAX_TOKENS || '1024', 10);
  return Number.isFinite(n) && n >= MIN_MAX_TOKENS ? n : MIN_MAX_TOKENS;
}

function isRetryable(status) {
  return status === 429 || status >= 500;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function chatOnce(provider, messages, max_tokens) {
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': BROWSER_UA,
    // Verified 28 Nov 2026: Node's fetch (Undici) with a keep-alive pooled
    // connection through a proxy hangs on api.groq.com when an Authorization
    // header is present (request never returns; curl and urllib are fine).
    // `Connection: close` forces a fresh connection per call and fixes it.
    // Scoring calls are infrequent, so the extra handshake is negligible.
    Connection: 'close',
  };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
  const res = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: provider.model,
      messages,
      max_tokens,
      temperature: 0.2,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Non-JSON error body (e.g. Cloudflare HTML): keep the status + snippet.
  }
  if (!res.ok) {
    const err = new Error(
      `${provider.name} HTTP ${res.status}: ${(body && body.error && body.error.message) || text.slice(0, 200)}`,
    );
    err.status = res.status;
    err.retryable = isRetryable(res.status);
    throw err;
  }
  const choice = body && body.choices && body.choices[0];
  const content = choice && choice.message ? choice.message.content : null;
  if (typeof content !== 'string' || content.trim() === '') {
    const err = new Error(`${provider.name} returned an empty reply (reasoning model needs max_tokens >= ${MIN_MAX_TOKENS})`);
    err.status = 502;
    err.retryable = false;
    throw err;
  }
  return {
    content: content.trim(),
    usage: (body && body.usage) || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    provider: provider.name,
    model: provider.model,
  };
}

// Extract the first complete JSON array from model output. Reasoning
// models sometimes append a stray bracket or a sentence after the JSON
// (observed 28 Nov 2026: `[{...}]]`); strict JSON.parse would fail the
// whole batch. This keeps the first balanced array and ignores the rest.
export function extractJsonArray(content) {
  const start = content.indexOf('[');
  if (start === -1) throw new Error('no JSON array in LLM reply');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < content.length; i++) {
    const ch = content[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return JSON.parse(content.slice(start, i + 1));
    }
  }
  throw new Error('unbalanced JSON array in LLM reply');
}


// same provider is retried once after a 60s backoff, then the next provider
// is tried. Returns { content, usage, provider, model }.
// onUsage(usage, providerName) is called after every successful call so the
// caller can accumulate token usage into state.json.
export async function chat(messages, opts = {}) {
  const env = opts.env || process.env;
  const providers = opts.providers || buildProviders(env);
  const tokens = maxTokens(env);
  const errors = [];
  for (const provider of providers) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await chatOnce(provider, messages, tokens);
        if (opts.onUsage) opts.onUsage(result.usage, result.provider);
        return result;
      } catch (err) {
        // A fetch timeout is transient (slow provider / queued reasoning
        // model), so it is retryable like a 429/5xx.
        if (err && err.name === 'TimeoutError') err.retryable = true;
        errors.push(`${provider.name} attempt ${attempt + 1}: ${err.message}`);
        if (!err.retryable || attempt === 1) break;
        if (opts.onBackoff) opts.onBackoff(provider.name, RETRY_BACKOFF_MS);
        await sleep(opts.backoffMs ?? RETRY_BACKOFF_MS);
      }
    }
  }
  const err = new Error(`all LLM providers failed: ${errors.join(' | ')}`);
  err.status = 503;
  err.retryable = false;
  err.providerErrors = errors;
  throw err;
}
