import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { readVoice, rememberedVoice, saveVoice } from '../src/components/settings/voice';
let values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());
it('モードの既定値と各モード・プロバイダーの声を保持する', () => {
  expect(readVoice('openai')).toBe('marin');
  expect(readVoice('both')).toBe('Kore');
  saveVoice('cedar', 'openai');
  saveVoice('Aoede', 'both');
  expect(readVoice('openai')).toBe('cedar');
  expect(readVoice('both')).toBe('Aoede');
  saveVoice(rememberedVoice('openai'), 'both');
  expect(readVoice('both')).toBe('cedar');
  expect(rememberedVoice('gemini')).toBe('Aoede');
  expect(() => saveVoice('Kore', 'openai')).toThrow();
  expect(readVoice('openai')).toBe('cedar');
});
it('旧設定を残して読み継ぎ、OpenAIのみではGeminiの声を使わない', () => {
  values.set('ledad.voice', 'Charon');
  expect(readVoice('both')).toBe('Charon');
  expect(readVoice('openai')).toBe('marin');
  saveVoice('cedar', 'both');
  expect(values.get('ledad.voice')).toBe('Charon');
});
it('破損した設定や保存失敗を既定値で隠さない', () => {
  values.set('ledad.voices', '{');
  expect(() => readVoice('both')).toThrow();
  expect(() => saveVoice('cedar', 'openai')).toThrow();
  expect(values.get('ledad.voices')).toBe('{');
});
it('Gemini単独はOpenAIの声を拒否し、3モードを独立して保持する', () => {
  saveVoice('cedar', 'both');
  saveVoice('Puck', 'gemini');
  expect(readVoice('both')).toBe('cedar');
  expect(readVoice('gemini')).toBe('Puck');
  expect(() => saveVoice('marin', 'gemini')).toThrow();
  expect(readVoice('gemini')).toBe('Puck');
});
it('旧併用の声を両方へ移し、新しいGemini単独へ持ち込まない', () => {
  values.set(
    'ledad.voices',
    JSON.stringify({
      modes: { openai: 'marin', gemini: 'cedar' },
      voices: { openai: 'cedar', gemini: 'Aoede' },
    }),
  );
  expect(readVoice('both')).toBe('cedar');
  expect(readVoice('gemini')).toBe('Kore');
  expect(rememberedVoice('gemini')).toBe('Aoede');
  saveVoice('Puck', 'gemini');
  expect(readVoice('gemini')).toBe('Puck');
  expect(readVoice('both')).toBe('cedar');
});
