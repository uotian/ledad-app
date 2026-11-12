import { z } from 'zod';
import { settingsSchema } from '@/lib/session/schema';
import type { Settings } from '@/lib/session/schema';

export type AIProvider = 'openai' | 'gemini';
export type AIMode = AIProvider | 'both';
const voiceStorageKey = 'ledad.voice';
const preferencesKey = 'ledad.voices';
const voiceSchema = settingsSchema.shape.voice;
const preferencesSchema = z
  .object({
    version: z.literal(2),
    modes: z.object({
      openai: voiceSchema.optional(),
      gemini: voiceSchema.optional(),
      both: voiceSchema.optional(),
    }),
    voices: z.object({ openai: voiceSchema.optional(), gemini: voiceSchema.optional() }),
  })
  .superRefine((value, ctx) => {
    if (
      (value.modes.openai && voiceProvider(value.modes.openai) !== 'openai') ||
      (value.modes.gemini && voiceProvider(value.modes.gemini) !== 'gemini') ||
      Object.entries(value.voices).some(([provider, voice]) => voiceProvider(voice) !== provider)
    ) {
      ctx.addIssue({ code: 'custom', message: '声の設定を読み込めません。' });
    }
  });
export function voiceProvider(voice: Settings['voice']): AIProvider {
  return voice === 'marin' || voice === 'cedar' ? 'openai' : 'gemini';
}
function preferences() {
  const raw = localStorage.getItem(preferencesKey);
  if (!raw) return preferencesSchema.parse({ version: 2, modes: {}, voices: {} });
  const value = JSON.parse(raw);
  if (value && value.version === undefined && value.modes) {
    value.modes.both = value.modes.gemini;
    delete value.modes.gemini;
    value.version = 2;
    const migrated = preferencesSchema.parse(value);
    localStorage.setItem(preferencesKey, JSON.stringify(migrated));
    return migrated;
  }
  return preferencesSchema.parse(value);
}
export function readVoice(mode?: AIMode): Settings['voice'] | null {
  const legacy = () => {
    const parsed = voiceSchema.safeParse(localStorage.getItem(voiceStorageKey));
    return parsed.success ? parsed.data : null;
  };
  if (!mode) {
    try {
      return legacy();
    } catch {
      return null;
    }
  }
  const saved = preferences().modes[mode];
  const old = legacy();
  return (
    saved ??
    (old && (mode === 'both' || voiceProvider(old) === mode)
      ? old
      : mode === 'openai'
        ? 'marin'
        : 'Kore')
  );
}
export function rememberedVoice(provider: AIProvider): Settings['voice'] {
  const saved = preferences().voices[provider];
  const legacy = readVoice();
  return (
    saved ??
    (legacy && voiceProvider(legacy) === provider
      ? legacy
      : provider === 'openai'
        ? 'marin'
        : 'Kore')
  );
}
export function saveVoice(voice: Settings['voice'], mode: AIMode) {
  voiceSchema.parse(voice);
  const saved = preferences();
  saved.modes[mode] = voice;
  saved.voices[voiceProvider(voice)] = voice;
  localStorage.setItem(preferencesKey, JSON.stringify(preferencesSchema.parse(saved)));
}
