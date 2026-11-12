'use client';

import { useEffect, useState } from 'react';
import { z } from 'zod';
import { formatTranscript } from '@/lib/session/transcript-display';
import { api } from '@/lib/api';
import { useI18n } from '@/components/settings/LanguageProvider';
import { useProfile } from '@/components/settings/profile/useProfile';

const resultSchema = z.object({ probability: z.number().min(0).max(1).nullable() });

export default function NameProbability({
  sessionId,
  text,
  enabled,
}: {
  sessionId: string;
  text: string;
  enabled: boolean;
}) {
  const { t } = useI18n();
  const profile = useProfile();
  const profileKey = JSON.stringify(profile);
  const key = JSON.stringify([sessionId, text, profileKey]);
  const [result, setResult] = useState<{ key: string; probability?: number; error?: string }>();
  const [retry, setRetry] = useState(0);
  const hasName = /[^\s,、]/.test(profile.name);
  useEffect(() => {
    if (!enabled || !hasName || !text.trim()) return;
    const controller = new AbortController();
    // Coalesce rapidly changing interim text; translations never trigger a second check.
    const timer = setTimeout(async () => {
      try {
        const value = resultSchema.parse(
          await api(`/api/sessions/${sessionId}/name-probability`, {
            method: 'POST',
            signal: controller.signal,
            body: JSON.stringify({ text, profile: JSON.parse(profileKey) }),
          }),
        );
        if (!controller.signal.aborted) {
          setResult({ key, probability: value.probability ?? undefined });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({
            key,
            error: error instanceof Error ? error.message : '判定できませんでした。',
          });
        }
      }
    }, 500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [sessionId, text, profileKey, key, enabled, hasName, retry]);

  if (!hasName || !text.trim()) return null;
  const current = result?.key === key ? result : undefined;
  if (!enabled && !current) return null;
  if (current?.error) {
    return (
      <button
        type="button"
        className="name-probability"
        title={current.error}
        aria-label={t('名前の言及確率を再判定')}
        disabled={!enabled}
        onClick={() => setRetry((value) => value + 1)}
      >
        —
      </button>
    );
  }
  if (current && current.probability === undefined) return null;
  const label =
    current?.probability === undefined ? '…' : `${Math.round(current.probability * 100)}%`;
  return (
    <span
      className="name-probability"
      title={t('あなたの名前・呼ばれ方への言及確率（AIの推定）')}
      aria-label={t('名前の言及確率 {probability}', { probability: label })}
    >
      {label}
    </span>
  );
}

export function NameCheckedText({
  sessionId,
  text,
  enabled,
}: {
  sessionId: string;
  text: string;
  enabled: boolean;
}) {
  return formatTranscript(text)
    .split('\n')
    .map((line, index) => (
      <span className="transcript-line" key={index}>
        <span>{line || '\u00a0'}</span>
        <NameProbability sessionId={sessionId} text={line} enabled={enabled} />
      </span>
    ));
}
