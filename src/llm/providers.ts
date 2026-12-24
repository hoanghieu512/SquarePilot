import type { CompleteArgs } from './client.js';

export type Provider = 'openrouter' | 'gemini';

export const PROVIDERS: Record<Provider, { label: string; url: string }> = {
  openrouter: { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1/chat/completions' },
  gemini: {
    label: 'Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  },
};

export function providerOf(model: string): Provider {
  return model.startsWith('gemini-') ? 'gemini' : 'openrouter';
}

const GEMINI_USD_PER_MILLION: Record<string, { input: number; output: number }> = {
  'gemini-4-carbon': { input: 4, output: 20 },
  'gemini-4-neon': { input: 3, output: 15 },
  'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
  'gemini-helium': { input: 1.5, output: 7.5 },
  'gemini-3.8-flash': { input: 1.5, output: 7.5 },
  'gemini-3.6-flash': { input: 1.5, output: 7.5 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
};

export function geminiCostUsd(model: string, promptTokens: number, outputTokens: number): number {
  const price = GEMINI_USD_PER_MILLION[model] ?? GEMINI_USD_PER_MILLION['gemini-4-carbon']!;
  return (promptTokens * price.input + outputTokens * price.output) / 1_000_000;
}

export function misspeltGeminiId(model: string): boolean {
  return /^(models\/)?gemini-/i.test(model) && providerOf(model) !== 'gemini';
}

export const GEMINI_OUTPUT_HEADROOM = 2;

const LOW_EFFORT_MAX_THINKING_TOKENS = 2048;

export function geminiEffort(reasoning: CompleteArgs['reasoning']): 'low' | 'medium' | 'high' | undefined {
  if (!reasoning) return undefined;
  if ('maxTokens' in reasoning) {
    return reasoning.maxTokens <= LOW_EFFORT_MAX_THINKING_TOKENS ? 'low' : 'medium';
  }
  return reasoning.effort === 'none' ? 'low' : reasoning.effort;
}
