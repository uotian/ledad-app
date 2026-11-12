import { GoogleGenAI, Modality } from '@google/genai/web';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it('実SDKでv1betaのLive接続に一時トークン・文字起こし設定・音声を送る', async () => {
  const sockets: Socket[] = [];
  class Socket {
    onopen?: () => void;
    onmessage?: (event: MessageEvent) => void;
    close = vi.fn();
    send = vi.fn((message: string) => {
      if (JSON.parse(message).setup) {
        queueMicrotask(() =>
          this.onmessage?.(
            new MessageEvent('message', { data: new Blob(['{"setupComplete":{}}']) }),
          ),
        );
      }
    });
    constructor(readonly url: string) {
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
  }
  vi.stubGlobal('WebSocket', Socket);
  const ai = new GoogleGenAI({
    apiKey: 'auth_tokens/test',
    httpOptions: { apiVersion: 'v1beta' },
  });
  const session = await ai.live.connect({
    model: 'gemini-3.5-transcribe-live',
    config: {
      responseModalities: [Modality.TEXT],
      inputAudioTranscription: { languageCodes: ['ja-JP'], customVocabulary: ['Ledad'] },
    },
    callbacks: { onmessage: vi.fn() },
  });
  const socket = sockets[0];
  const url = new URL(socket.url);
  expect(url.origin).toBe('wss://generativelanguage.googleapis.com');
  expect(url.pathname.replace(/^\/+/, '/')).toBe(
    '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained',
  );
  expect(url.searchParams.get('access_token')).toBe('auth_tokens/test');
  expect(url.searchParams.has('key')).toBe(false);
  expect(JSON.parse(socket.send.mock.calls[0][0]).setup).toMatchObject({
    model: 'models/gemini-3.5-transcribe-live',
    generationConfig: { responseModalities: ['TEXT'] },
    inputAudioTranscription: { languageCodes: ['ja-JP'], customVocabulary: ['Ledad'] },
  });
  session.sendRealtimeInput({ audio: { data: 'AAA=', mimeType: 'audio/pcm;rate=16000' } });
  expect(JSON.parse(socket.send.mock.calls.at(-1)![0])).toEqual({
    realtimeInput: { audio: { data: 'AAA=', mimeType: 'audio/pcm;rate=16000' } },
  });
  session.close();
  expect(socket.close).toHaveBeenCalledOnce();
});
