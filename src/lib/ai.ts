import type { AiProvider, Settings } from '../types';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const GEMINI_URL = (model: string, key: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

export function getApiKeyFor(provider: AiProvider, settings: Settings): string {
  if (provider === 'openrouter') return settings.openrouterApiKey;
  if (provider === 'gemini') return settings.googleApiKey;
  if (provider === 'deepseek') return settings.deepseekApiKey;
  return settings.anthropicApiKey;
}

export function getActiveApiKey(settings: Settings): string {
  return getApiKeyFor(settings.aiProvider, settings);
}

async function callAnthropic(
  messages: Message[],
  maxTokens: number,
  settings: Settings
): Promise<string> {
  const res = await fetch(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': settings.anthropicApiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    },
    body: JSON.stringify({
      model: settings.summaryModel,
      max_tokens: maxTokens,
      messages,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Anthropic API ${res.status}: ${body}`);
  }

  const data = await res.json() as { content: Array<{ type: string; text: string }> };
  return data.content[0]?.text?.trim() ?? '';
}

// OpenRouter and DeepSeek both speak the OpenAI chat-completions dialect
async function callOpenAICompat(
  name: string,
  url: string,
  apiKey: string,
  model: string,
  messages: Message[],
  maxTokens: number
): Promise<string> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      messages,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${name} API ${res.status}: ${body}`);
  }

  const data = await res.json() as { choices: Array<{ message: { content: string } }> };
  return data.choices[0]?.message?.content?.trim() ?? '';
}

async function callGemini(
  messages: Message[],
  settings: Settings
): Promise<string> {
  const model = settings.summaryModel || 'gemini-2.0-flash-lite';
  const res = await fetch(GEMINI_URL(model, settings.googleApiKey), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Gemini API ${res.status}: ${body}`);
  }

  const data = await res.json() as { candidates: Array<{ content: { parts: Array<{ text: string }> } }> };
  return data.candidates[0]?.content?.parts[0]?.text?.trim() ?? '';
}

async function callAI(
  messages: Message[],
  maxTokens: number,
  settings: Settings
): Promise<string> {
  if (settings.aiProvider === 'openrouter') {
    return callOpenAICompat('OpenRouter', OPENROUTER_URL, settings.openrouterApiKey, settings.summaryModel, messages, maxTokens);
  }
  if (settings.aiProvider === 'deepseek') {
    return callOpenAICompat('DeepSeek', DEEPSEEK_URL, settings.deepseekApiKey, settings.summaryModel || 'deepseek-chat', messages, maxTokens);
  }
  if (settings.aiProvider === 'gemini') return callGemini(messages, settings);
  return callAnthropic(messages, maxTokens, settings);
}

// ─── Tab summary ─────────────────────────────────────────────────────────────

export async function generateTabSummary(
  title: string,
  url: string,
  pageContent: string,
  settings: Settings
): Promise<string> {
  if (!getActiveApiKey(settings) || !settings.summaryEnabled) return '';

  const prompt = [
    `Summarize this web page in ONE concise sentence (max 20 words). Focus on the main topic.`,
    `Title: ${title}`,
    `URL: ${url}`,
    pageContent ? `Content excerpt:\n${pageContent.slice(0, 600)}` : '',
    `Return only the summary sentence. No preamble, no punctuation at start.`,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    return await callAI([{ role: 'user', content: prompt }], 80, settings);
  } catch (err) {
    console.error('[TabZero] summary error:', err);
    return '';
  }
}

// ─── Semantic / context search ───────────────────────────────────────────────

export interface SearchableTab {
  index: number;
  title: string;
  url: string;
  summary?: string;
}

export async function semanticSearch(
  query: string,
  tabs: SearchableTab[],
  settings: Settings
): Promise<number[]> {
  if (!getActiveApiKey(settings) || tabs.length === 0) return [];

  const list = tabs
    .map((t) => `[${t.index}] ${t.title} — ${t.url}${t.summary ? ` · ${t.summary}` : ''}`)
    .join('\n');

  const prompt = [
    `Query: "${query}"`,
    ``,
    `From this list of browser tabs, return the indices of the most relevant ones, ordered by relevance (comma-separated). Return "none" if nothing matches.`,
    ``,
    list,
  ].join('\n');

  try {
    const result = await callAI([{ role: 'user', content: prompt }], 60, settings);
    if (result.trim().toLowerCase() === 'none') return [];
    return result
      .split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n) && n >= 0 && n < tabs.length);
  } catch {
    return [];
  }
}
