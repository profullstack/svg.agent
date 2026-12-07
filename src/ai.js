/**
 * The model layer: @profullstack/ai-providers, c0mpute first (house rule),
 * OpenAI / Anthropic alternating as the fallback when their keys are set.
 *
 * A person is waiting on a build, so c0mpute gets a short budget before the
 * fallback takes over. c0mpute still answers slower than its gateway holds a
 * request (~15 s), so every model call runs inside a job the client polls.
 * A fresh router per call: a shared one parks c0mpute after one dropped job,
 * which would push everything that follows onto the paid fallback.
 */
import { createAiProviders } from '@profullstack/ai-providers';

const build = () => createAiProviders({
  env: {
    ...process.env,
    C0MPUTE_MODELS: process.env.C0MPUTE_MODELS || 'eriktonon/qwen3.8-uncensored:9b,qwen3:4b,qwen2.5:7b',
    C0MPUTE_TIMEOUT_MS: process.env.C0MPUTE_TIMEOUT_MS || '90000',
    C0MPUTE_STALL_MS: process.env.C0MPUTE_STALL_MS || '40000',
  },
});

let stub = null;
/** Tests swap the model layer: fn({system, user, maxTokens}) -> {text, provider, model}. */
export const setAi = (fn) => { stub = fn; };

/** Reasoning models stream their thinking first; keep only the answer. */
export function stripThink(text) {
  let s = String(text ?? '');
  const end = s.lastIndexOf('</think>');
  if (end >= 0) s = s.slice(end + 8);
  else if (/^\s*<think>/i.test(s)) return '';
  return s.trim();
}

/** One model call. Returns {text, provider, model}; the provider is recorded with what it wrote. */
export async function generate({ system, user, maxTokens = 1200, temperature = 0.3, attempts = 2 }) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try {
      const r = stub
        ? await stub({ system, user, maxTokens, temperature })
        : await build().generateText({ system, user, maxTokens, temperature });
      const text = stripThink(r.text ?? r);
      if (text.length < 2) throw new Error('the model returned nothing');
      return { text, provider: r.provider || '', model: r.model || '' };
    } catch (e) {
      last = e;
      if (i < attempts) await new Promise((res) => setTimeout(res, 1200 * i));
    }
  }
  throw last;
}
