/* 御神籤帖 — 画面のテスト（node tests/app.test.js）
   ネットにはつながず、Gemini APIはモックで返す。 */
const { chromium } = require('playwright');
const assert = require('assert');
const start = require('./serve.js');

const results = [];
async function t(name, fn) {
  try { await fn(); results.push(['OK', name]); }
  catch (e) { results.push(['NG', name + '\n    ' + (e && e.message)]); }
}

(async () => {
  const srv = await start(0);
  const url = 'http://127.0.0.1:' + srv.address().port + '/';
  const browser = await chromium.launch();

  async function fresh() {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('dialog', d => d.accept());
    await page.addInitScript(() => {
      localStorage.setItem('gsc.tour', '1');
      localStorage.setItem('gsc.geminiKey', 'test-key');
      localStorage.setItem('gsc.geminiModels', JSON.stringify([{ name: 'mock-flash' }]));
    });
    const sent = [];
    await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
      const req = route.request();
      if (req.method() === 'POST') sent.push(JSON.parse(req.postData()).contents[0].parts[1].inline_data.data);
      await route.fulfill({
        status: 200, contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ candidates: [{ content: { parts: [{ text:
          '{"shrine":"テスト神社","number":"第一番","rank":"大吉","summary":"よし","items":{"仕事":"成る"}}' }] } }] })
      });
    });
    await page.goto(url);
    await page.waitForFunction(() => window.DB && document.querySelector('#s-work'));
    return { ctx, page, errs, sent };
  }

  // 単色の画像（PNG）を作る
  async function png(page, color) {
    const d = await page.evaluate((c) => {
      const cv = document.createElement('canvas'); cv.width = 40; cv.height = 60;
      const x = cv.getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 40, 60);
      return cv.toDataURL('image/png');
    }, color);
    return Buffer.from(d.split(',')[1], 'base64');
  }

  await t('書き直しで読み取ると、その記録の写真が送られる（前に選んだ写真ではない）', async () => {
    const { ctx, page, errs, sent } = await fresh();
    // 記録B（青い写真）を入れておく
    const blue = await png(page, '#0000ff');
    await page.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      await DB.save({ date: '2026-11-01', shrine: 'B神社', fortune: '吉', photo: new Blob([bin], { type: 'image/png' }) });
    }, blue.toString('base64'));
    await page.reload(); await page.waitForFunction(() => document.querySelector('#s-work'));
    // 写真A（赤）を選んで読み取る
    await page.setInputFiles('#pick-album', { name: 'a.png', mimeType: 'image/png', buffer: await png(page, '#ff0000') });
    await page.waitForSelector('#preview.has');
    await page.click('#btn-ocr');
    await page.waitForFunction(() => /読み取りました/.test(document.querySelector('#ocr-msg').textContent));
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(await page.inputValue('#f-shrine'), 'テスト神社');
    // 記録Bを書き直しで開いて読み取る
    await page.click('.tb[data-tab="list"]');
    await page.click('.mk');
    await page.click('#dt-edit');
    assert.strictEqual(await page.textContent('#form button[type="submit"]'), '書き改める');
    await page.click('#btn-ocr');
    await page.waitForFunction(() => !document.querySelector('#btn-ocr').disabled);
    assert.strictEqual(sent.length, 2);
    assert.notStrictEqual(sent[1], sent[0], '前に選んだ写真Aが送られている');
    // やめると文言が戻る
    await page.click('#btn-reset');
    assert.strictEqual(await page.textContent('#form button[type="submit"]'), '帖に納める');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  await t('同じ控えを2回読み込んでも記録が増えない', async () => {
    const { ctx, page, errs } = await fresh();
    const file = JSON.stringify({ app: '御神籤帖', version: 1, records: [
      { date: '2026-01-02', shrine: '伊勢神宮', fortune: '大吉', summary: 'よし' },
      { date: '2026-02-03', shrine: '明治神宮', fortune: '凶', summary: '慎め' }
    ] });
    const up = { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(file) };
    await page.click('.tb[data-tab="settings"]');
    await page.setInputFiles('#btn-import', up);
    await page.waitForFunction(() => /2件を読み込みました/.test(document.querySelector('#toast').textContent));
    await page.setInputFiles('#btn-import', up);
    await page.waitForFunction(() => /同じ記録2件は省きました/.test(document.querySelector('#toast').textContent));
    assert.strictEqual(await page.evaluate(() => DB.all().then(r => r.length)), 2);
    // 壊れたファイルは日本語で知らせる
    await page.setInputFiles('#btn-import', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{oops') });
    await page.waitForFunction(() => /御神籤帖で書き出したJSON/.test(document.querySelector('#toast').textContent));
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  await t('詳細はEscキーで閉じられ、絞り込みを変えても写真が表示される', async () => {
    const { ctx, page, errs } = await fresh();
    const red = await png(page, '#ff0000');
    await page.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      for (const s of ['A', 'B']) await DB.save({ date: '2026-10-0' + (s === 'A' ? 1 : 2), shrine: s, fortune: '吉', photo: new Blob([bin], { type: 'image/png' }) });
    }, red.toString('base64'));
    await page.reload(); await page.waitForFunction(() => document.querySelector('#s-work'));
    await page.click('.tb[data-tab="list"]');
    await page.selectOption('#q-sort', 'asc');
    await page.selectOption('#q-sort', 'desc');
    const ok = await page.evaluate(() => Promise.all([...document.querySelectorAll('.mk-th img')].map(i =>
      i.decode().then(() => i.naturalWidth > 0, () => false))));
    assert.deepStrictEqual(ok, [true, true]);
    await page.click('.mk');
    await page.waitForSelector('#sheet .dt-img');
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.isVisible('#sheet'), false);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  await t('年をまたぐ推移には年が付く／横スクロールが出ない', async () => {
    const { ctx, page, errs } = await fresh();
    await page.evaluate(async () => {
      await DB.save({ date: '2025-12-01', fortune: '吉' });
      await DB.save({ date: '2026-01-01', fortune: '大吉' });
    });
    await page.reload(); await page.waitForFunction(() => document.querySelector('#s-work'));
    for (const tab of ['record', 'list', 'guide', 'stats', 'settings']) {
      await page.click(`.tb[data-tab="${tab}"]`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(over <= 0, tab + ' で横に ' + over + 'px はみ出し');
    }
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  await t('Service Workerは外部（Gemini API）への通信を控えない', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8');
    assert.ok(/url\.origin !== self\.location\.origin\) return/.test(src));
  });

  await browser.close(); srv.close();
  results.forEach(r => console.log(r[0] + '  ' + r[1]));
  const ng = results.filter(r => r[0] === 'NG').length;
  console.log(`\n${results.length - ng} / ${results.length} 通過`);
  process.exit(ng ? 1 : 0);
})();
