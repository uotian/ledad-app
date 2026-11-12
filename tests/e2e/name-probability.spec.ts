import { expect, test, type Route } from '@playwright/test';

test('各文の確率、表記揺れの原文、訂正時の古い応答、失敗と再試行', async ({
  page,
  request,
  context,
}) => {
  const base = 'http://127.0.0.1:4320/api/sessions';
  const session = await (await request.post(base, { data: { title: '行ごとの確率' } })).json();
  session.status = 'active';
  const text = 'ないとうさん、確認してください。次の議題です。';
  session.transcripts = [
    {
      id: crypto.randomUUID(),
      text,
      translation: 'Please check. Next topic.',
      translationLanguage: 'ja',
      timestamp: new Date().toISOString(),
      source: 'microphone',
      analyzed: true,
      disposition: 'open',
    },
  ];
  await request.put(`${base}/${session.id}`, { data: session });
  await page.addInitScript(() => {
    localStorage.setItem('ledad.profile.v1', JSON.stringify({ name: '内藤 Naito', aliases: '' }));
    localStorage.setItem('ledad.analyzeIntervalSeconds', '300');
  });
  const calls: string[] = [];
  let delayed: Route | undefined;
  let failures = 0;
  await context.route('http://127.0.0.1:4319/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/name-probability')) {
      const data = route.request().postDataJSON();
      calls.push(data.text);
      expect(data.profile.name).toBe('内藤 Naito');
      if (data.text === '訂正前です。') {
        delayed = route;
        return;
      }
      if (data.text === '失敗です。' && failures++ === 0) {
        await route.fulfill({ status: 502, json: { error: '判定エラー' } });
        return;
      }
      await route.fulfill({ json: { probability: data.text.includes('ないとう') ? 0.87 : 0.02 } });
    } else if (url.endsWith('/translate-transcript')) {
      await route.fulfill({
        json: { text: route.request().postDataJSON().text, translation: '訳文' },
      });
    } else if (url.endsWith('/analyze')) {
      await route.fulfill({ status: 503, json: { error: 'Test' } });
    } else await route.continue({ url: url.replace(':4319', ':4320') });
  });
  try {
    await page.goto(`/session/?id=${session.id}`);
    const rows = page.locator('.transcript-line');
    await expect(rows.filter({ hasText: 'ないとう' }).locator('.name-probability')).toHaveText(
      '87%',
    );
    await expect(rows.filter({ hasText: '次の議題' }).locator('.name-probability')).toHaveText(
      '2%',
    );
    expect(calls).toEqual(
      expect.arrayContaining(['ないとうさん、確認してください。', '次の議題です。']),
    );
    expect(calls).toHaveLength(2);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 960 });
      const row = rows.filter({ hasText: 'ないとう' });
      const source = await row.locator('span').first().boundingBox();
      const badge = await row.locator('.name-probability').boundingBox();
      expect(badge!.x).toBeGreaterThanOrEqual(source!.x + source!.width);
      expect(badge!.x + badge!.width).toBeLessThanOrEqual(width);
    }
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByRole('button', { name: '会話を手入力で追加' }).click();
    const input = page.getByRole('textbox', { name: '会話を手入力', exact: true });
    await input.fill('訂正前です。');
    await page.getByRole('button', { name: 'Preview transcription' }).click();
    await expect.poll(() => !!delayed).toBe(true);
    await input.fill('訂正後です。');
    await page.getByRole('button', { name: 'Preview transcription' }).click();
    await expect(rows.filter({ hasText: '訂正後' }).locator('.name-probability')).toHaveText('2%');
    await delayed!.fulfill({ json: { probability: 0.99 } }).catch(() => {});
    await expect(page.locator('.name-probability').filter({ hasText: '99%' })).toHaveCount(0);
    await input.fill('失敗です。');
    await page.getByRole('button', { name: 'Preview transcription' }).click();
    await page.getByRole('button', { name: '名前の言及確率を再判定' }).click();
    await expect(rows.filter({ hasText: '失敗です。' }).locator('.name-probability')).toHaveText(
      '2%',
    );
  } finally {
    await request.delete(`${base}/${session.id}`);
  }
});
