import { test, expect } from '@playwright/test';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

async function makePdf(lines, withOutline = false) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < lines.length; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(lines[i], { x: 50, y: 740, font, size: 18 });
  }
  if (withOutline && lines.length >= 2) {
    const ctx = pdf.context;
    const item1Ref = ctx.nextRef();
    const item2Ref = ctx.nextRef();
    const outlinesRef = ctx.nextRef();
    const pages = pdf.getPages();
    ctx.assign(item1Ref, ctx.obj({
      Title: PDFString.of('Chapter 1'),
      Parent: outlinesRef,
      Next: item2Ref,
      Dest: [pages[0].ref, PDFName.of('Fit')],
    }));
    ctx.assign(item2Ref, ctx.obj({
      Title: PDFString.of('Chapter 2'),
      Parent: outlinesRef,
      Prev: item1Ref,
      Dest: [pages[1].ref, PDFName.of('Fit')],
    }));
    ctx.assign(outlinesRef, ctx.obj({
      Type: PDFName.of('Outlines'),
      First: item1Ref,
      Last: item2Ref,
      Count: 2,
    }));
    pdf.catalog.set(PDFName.of('Outlines'), outlinesRef);
  }
  return Buffer.from(await pdf.save());
}

test('pairing suggestions, 3 pairing flows, swap, rename, delete, and session restore', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  const folder = `pair-case-${Date.now()}`;
  expect((await request.post('/api/folders', { data: { name: folder } })).ok()).toBeTruthy();

  const enPdf = await makePdf(['Alpha page one', 'Alpha page two', 'Alpha page three']);
  const zhPdf = await makePdf(['Beta page one', 'Beta page two', 'Beta page three', 'Beta page four']);
  const arxivEn = await makePdf(['Arxiv EN']);
  const arxivZh = await makePdf(['Arxiv ZH']);

  // 规则 1：_zh 后缀匹配
  await request.post(`/api/import?folder=${folder}&name=${encodeURIComponent('Fork-JEPA_2611.28350.pdf')}`, { data: enPdf });
  await request.post(`/api/import?folder=${folder}&name=${encodeURIComponent('Fork-JEPA_2611.28350_zh.pdf')}`, { data: zhPdf });
  // 规则 2：arXiv 编号匹配（中英文不同名）
  const folder2 = `${folder}-arxiv`;
  await request.post('/api/folders', { data: { name: folder2 } });
  await request.post(`/api/import?folder=${folder2}&name=${encodeURIComponent('04_PIMMUR_2509.18052v4.pdf')}`, { data: arxivEn });
  await request.post(`/api/import?folder=${folder2}&name=${encodeURIComponent('PIMMUR_2509.18052_中文版.pdf')}`, { data: arxivZh });

  await page.goto('/?fresh=1');
  const sugBox = page.locator('#pair-suggestions');
  await expect(sugBox).toBeVisible();
  await expect(sugBox).toContainText('同目录命名匹配');
  await expect(sugBox).toContainText('同论文编号匹配');

  // 确认第一条命名建议
  await sugBox.locator('.confirm-btn').first().click();
  const pairCard = page.locator('.library-pair-card').first();
  await expect(pairCard).toBeVisible();

  // 单击配对卡片一键双栏打开
  await pairCard.click();
  await expect(page.locator('#pane-0 .filename')).toContainText('Fork-JEPA_2611.28350.pdf');
  await expect(page.locator('#pane-1 .filename')).toContainText('Fork-JEPA_2611.28350_zh.pdf');
  await expect(page.locator('#active-pair-pill')).toBeVisible();

  // 跳到左栏第 2 页、右栏第 3 页并保留对齐状态
  await page.locator('#sync-scroll').uncheck();
  await page.locator('#pane-0 .page-input').fill('2');
  await page.locator('#pane-0 .page-input').press('Enter');
  await page.locator('#pane-1 .page-input').fill('3');
  await page.locator('#pane-1 .page-input').press('Enter');
  await page.waitForTimeout(700); // 等待防抖状态保存

  // 重新访问主页自动恢复上次阅读现场（包括左右文档与页码）
  await page.goto('/');
  await expect(page.locator('#pane-0 .filename')).toContainText('Fork-JEPA_2611.28350.pdf');
  await expect(page.locator('#pane-1 .filename')).toContainText('Fork-JEPA_2611.28350_zh.pdf');
  await expect(page.locator('#pane-0 .page-input')).toHaveValue('2');
  await expect(page.locator('#pane-1 .page-input')).toHaveValue('3');

  // 互换左右后刷新，验证会话与配对均保持互换状态
  await page.locator('#swap-panes').click();
  await expect(page.locator('#pane-0 .filename')).toContainText('Fork-JEPA_2611.28350_zh.pdf');
  await expect(page.locator('#pane-1 .filename')).toContainText('Fork-JEPA_2611.28350.pdf');
  await expect(page.locator('#pane-0 .page-input')).toHaveValue('3');
  await expect(page.locator('#pane-1 .page-input')).toHaveValue('2');
  await page.waitForTimeout(700);
  await page.goto('/');
  await expect(page.locator('#pane-0 .filename')).toContainText('Fork-JEPA_2611.28350_zh.pdf');
  await expect(page.locator('#pane-1 .filename')).toContainText('Fork-JEPA_2611.28350.pdf');
  await expect(page.locator('#pane-0 .page-input')).toHaveValue('3');
  await expect(page.locator('#pane-1 .page-input')).toHaveValue('2');

  // 验证卡片始终持有最新进度（切走再点原卡片仍恢复第 3 / 第 2 页，不回退到第 1 页）
  await page.locator('#pane-0 .close-file').click();
  await page.locator('#pane-1 .close-file').click();
  await pairCard.click();
  await expect(page.locator('#pane-0 .page-input')).toHaveValue('3');
  await expect(page.locator('#pane-1 .page-input')).toHaveValue('2');

  // 改名配对卡片
  await pairCard.locator('button', { hasText: '改名' }).click();
  await page.locator('#pair-title-edit-input').fill('我的JEPA对读');
  await page.locator('#pair-title-form button[type="submit"]').click();
  await expect(pairCard).toContainText('我的JEPA对读');

  // 解绑后再通过顶栏“关联当前两份”重新绑定
  await pairCard.locator('button', { hasText: '解绑' }).click();
  await expect(page.locator('#pair-current')).toBeVisible();
  await page.locator('#pair-current').click();
  await expect(page.locator('.library-pair-card')).toHaveCount(1);

  // 通过文件更多菜单重命名文件并验证更新同步
  const singleRow = page.locator('.library-file').filter({ hasText: '04_PIMMUR_2509.18052v4.pdf' });
  await singleRow.locator('.row-more-btn').click();
  await page.locator('.context-menu button', { hasText: '重命名' }).click();
  await page.locator('#rename-input').fill('PIMMUR_Renamed');
  await page.locator('#rename-form button[type="submit"]').click();
  await expect(page.locator('.library-file').filter({ hasText: 'PIMMUR_Renamed.pdf' })).toBeVisible();

  // 删除文件二次确认
  await page.locator('.library-file').filter({ hasText: 'PIMMUR_Renamed.pdf' }).locator('.row-more-btn').click();
  await page.locator('.context-menu button', { hasText: '从文档库删除' }).click();
  await expect(page.locator('#delete-dialog')).toBeVisible();
  await page.locator('#delete-confirm-btn').click();
  await expect(page.locator('.library-file').filter({ hasText: 'PIMMUR_Renamed.pdf' })).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('strict 1:1 panes, hand mode, Ctrl shortcuts, search, outline state and 3 themes', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  const folder = `ui-case-${Date.now()}`;
  await request.post('/api/folders', { data: { name: folder } });
  const leftPdf = await makePdf(['Quantum resonance page one', 'Second page with keyword beacon', 'Third page'], true);
  const rightPdf = await makePdf(['Translated line one', 'Translated beacon line two', 'Third translated page']);
  await request.post(`/api/import?folder=${folder}&name=left.pdf`, { data: leftPdf });
  await request.post(`/api/import?folder=${folder}&name=right.pdf`, { data: rightPdf });

  await page.goto('/?fresh=1');
  await page.locator('.library-file').filter({ hasText: 'left.pdf' }).getByRole('button', { name: '左栏' }).click();
  await page.locator('.library-file').filter({ hasText: 'right.pdf' }).getByRole('button', { name: '右栏' }).click();
  await expect(page.locator('#pane-0 canvas').first()).toBeVisible();
  await expect(page.locator('#pane-1 canvas').first()).toBeVisible();

  // 1. 严格 1:1 不可拖拽分栏校验
  const box0 = await page.locator('#pane-0').boundingBox();
  const box1 = await page.locator('#pane-1').boundingBox();
  expect(Math.abs(box0.width - box1.width)).toBeLessThanOrEqual(1.5);

  // 2. 抓手拖拽模式（切换 H、按住鼠标拖动画布滚动、不触发划词栏）
  await page.keyboard.press('h');
  await expect(page.locator('body')).toHaveClass(/hand-mode/);
  const vc = page.locator('#pane-0 .viewer-container');
  const vcBox = await vc.boundingBox();
  const beforeTop = await vc.evaluate(e => e.scrollTop);
  await page.mouse.move(vcBox.x + vcBox.width / 2, vcBox.y + 150);
  await page.mouse.down();
  await page.mouse.move(vcBox.x + vcBox.width / 2, vcBox.y + 40, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  expect(await vc.evaluate(e => e.scrollTop)).toBeGreaterThan(beforeTop + 50);
  await expect(page.locator('.mark-selection-toolbar')).toBeHidden();
  await page.keyboard.press('v');
  await expect(page.locator('body')).not.toHaveClass(/hand-mode/);

  // 3. 快捷键缩放：Ctrl+= 放大，Ctrl+- 缩小，Ctrl+0 适应宽度
  const zoom0 = page.locator('#pane-0 .zoom-input');
  const initialZoom = parseFloat(await zoom0.inputValue());
  await page.keyboard.press('Control+=');
  await expect.poll(async () => parseFloat(await zoom0.inputValue())).toBeGreaterThan(initialZoom);
  await page.keyboard.press('Control+-');
  await expect.poll(async () => parseFloat(await zoom0.inputValue())).toBeCloseTo(initialZoom, 0);
  await page.keyboard.press('Control+0');
  await expect(page.locator('#pane-0 .viewer-container')).toBeVisible();

  // 4. 文内搜索（Ctrl+F，统计命中、跳转、高亮、Esc 关闭）
  await page.keyboard.press('Control+f');
  await expect(page.locator('#search-bar')).toBeVisible();
  await page.locator('#search-input').fill('beacon');
  await expect(page.locator('#search-count')).toHaveText('1 / 2');
  await expect(page.locator('.search-hit')).toHaveCount(2);
  await page.locator('#search-next').click();
  await expect(page.locator('#search-count')).toHaveText('2 / 2');
  await page.keyboard.press('Escape');
  await expect(page.locator('#search-bar')).toBeHidden();

  // 5. 有大纲左栏可展开并跳转第 2 页；无大纲右栏明确置灰提示
  const leftOutlineBtn = page.locator('#pane-0 [data-pane-action="outline"]');
  await expect(leftOutlineBtn).toBeEnabled();
  await leftOutlineBtn.click();
  await expect(page.locator('#pane-0 .pane-outline')).toBeVisible();
  await page.locator('#pane-0 .outline-item', { hasText: 'Chapter 2' }).click();
  await expect(page.locator('#pane-0 .page-input')).toHaveValue('2');
  await expect(page.locator('#pane-1 [data-pane-action="outline"]')).toBeDisabled();

  // 6. 三主题切换与持久化
  await page.locator('#theme-toggle').click();
  await page.locator('[data-theme-choice="warm"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'warm');
  await page.locator('[data-theme-choice="dark"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#pdf-dark-filter').check();
  await expect(page.locator('html')).toHaveAttribute('data-pdf-dark-filter', 'true');
  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-pdf-dark-filter', 'true');

  expect(errors).toEqual([]);
});

test('regression: delete protection, fast pair switch race, filtered markdown export, and chunked UTF-8', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  // 1. 删除/重命名非 PDF 受保护文件返回 403 + UTF-8 中文标题
  expect((await request.post('/api/delete', { data: { path: '.parallel-reader.sqlite' } })).status()).toBe(403);
  expect((await request.post('/api/rename', { data: { path: '.parallel-reader.sqlite', newName: 'evil' } })).status()).toBe(403);

  const f = `race-${Date.now()}`;
  await request.post('/api/folders', { data: { name: f } });
  const p1 = await makePdf(['Pair A Left']);
  const p2 = await makePdf(['Pair A Right']);
  const p3 = await makePdf(['Pair B Left Beacon']);
  const p4 = await makePdf(['Pair B Right Beacon']);
  await request.post(`/api/import?folder=${f}&name=a1.pdf`, { data: p1 });
  await request.post(`/api/import?folder=${f}&name=a2.pdf`, { data: p2 });
  await request.post(`/api/import?folder=${f}&name=b1.pdf`, { data: p3 });
  await request.post(`/api/import?folder=${f}&name=b2.pdf`, { data: p4 });

  const pairA = await (await request.post('/api/pairs', { data: { leftPath: `${f}/a1.pdf`, rightPath: `${f}/a2.pdf`, title: '中文标题甲' } })).json();
  const pairB = await (await request.post('/api/pairs', { data: { leftPath: `${f}/b1.pdf`, rightPath: `${f}/b2.pdf`, title: '中文标题乙' } })).json();
  expect(pairA.title).toBe('中文标题甲');

  await page.goto('/?fresh=1');
  // 2. 快速切换配对：延迟 a1.pdf，先点 pairA 再立即点 pairB，最终界面必须停留 pairB
  let releaseSlow;
  const slowGate = new Promise(resolve => { releaseSlow = resolve; });
  await page.route('**/api/pdf?**', async route => {
    if (decodeURIComponent(route.request().url()).includes(`${f}/a1.pdf`)) await slowGate;
    await route.continue();
  });

  const waitingA = page.waitForRequest(req => decodeURIComponent(req.url()).includes(`${f}/a1.pdf`));
  await page.locator(`.library-pair-card[data-pair-id="${pairA.id}"]`).click();
  await waitingA;
  await page.locator(`.library-pair-card[data-pair-id="${pairB.id}"]`).click();
  await expect(page.locator('#pane-0 .filename')).toHaveText('b1.pdf');
  await expect(page.locator('#pane-1 .filename')).toHaveText('b2.pdf');

  releaseSlow();
  await page.waitForTimeout(250);
  await expect(page.locator('#pane-0 .filename')).toHaveText('b1.pdf');
  await expect(page.locator('#pane-1 .filename')).toHaveText('b2.pdf');

  // 3. 筛选导出 Markdown 严格不带出被隐藏的关联批注
  await page.locator('#pane-0 .textLayer span').filter({ hasText: /Beacon/ }).first().evaluate(el => {
    const r = document.createRange(); r.selectNodeContents(el);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await page.locator('[data-mark-action="note"]').click();
  await page.locator('.mark-editor [data-edit-color="yellow"]').click();
  await page.locator('.mark-editor textarea').fill('公开黄笔记');
  await page.locator('.mark-editor button[type="submit"]').click();

  await page.locator('#marks-tab').click();
  await page.locator('.mark-library-edit').first().click();
  await page.locator('[data-mark-edit="link"]').click();
  await page.locator('#pane-1 .textLayer span').filter({ hasText: /Beacon/ }).first().evaluate(el => {
    const r = document.createRange(); r.selectNodeContents(el);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await page.locator('[data-mark-action="note"]').click();
  await page.locator('.mark-editor [data-edit-color="pink"]').click();
  await page.locator('.mark-editor textarea').fill('私密粉笔记');
  await page.locator('.mark-editor button[type="submit"]').click();

  // 按黄色筛选并导出 Markdown，不得包含“私密粉笔记”
  await page.locator('#mark-color-filter').selectOption('yellow');
  await expect(page.locator('#mark-export-md')).toContainText('导出筛选 (1)');
  const dl = page.waitForEvent('download');
  await page.locator('#mark-export-md').click();
  const mdFile = await dl;
  const { readFile } = await import('node:fs/promises');
  const mdText = (await readFile(await mdFile.path())).toString('utf8');
  expect(mdText).toContain('公开黄笔记');
  expect(mdText).not.toContain('私密粉笔记');

  // 4. 交叉导航竞态（慢单文件被后点配对取消）+ 互换后旧 pairState 请求不覆盖新配对
  const pSolo = await makePdf(['Solo One', 'Solo Two']);
  await request.post(`/api/import?folder=${f}&name=solo.pdf`, { data: pSolo });
  const staleRes = await request.post('/api/session', {
    data: {
      expectedEpoch: 0,
      session: {
        pairId: pairB.id,
        leftPath: `${f}/b2.pdf`,
        rightPath: `${f}/b1.pdf`,
        state: { leftPage: 99 },
      },
      pairState: {
        id: pairB.id,
        leftPath: `${f}/b2.pdf`,
        rightPath: `${f}/b1.pdf`,
        state: { leftPage: 99 },
      },
    },
  });
  expect(staleRes.ok()).toBeTruthy();
  const staleSessionRes = await request.post('/api/session', {
    data: {
      expectedEpoch: null,
      session: {
        pairId: null,
        leftPath: `${f}/b2.pdf`,
        rightPath: `${f}/b1.pdf`,
        state: { leftPage: 88 },
      },
    },
  });
  expect(staleSessionRes.ok()).toBeTruthy();
  const staleOmittedRes = await request.post('/api/session', {
    data: {
      session: {
        pairId: pairB.id,
        leftPath: `${f}/b2.pdf`,
        rightPath: `${f}/b1.pdf`,
        state: { leftPage: 77 },
      },
    },
  });
  expect(staleOmittedRes.ok()).toBeTruthy();
  const sessJson = await (await request.get('/api/session')).json();
  expect(sessJson.session.state?.leftPage).not.toBe(77);
  expect(sessJson.session.state?.leftPage).not.toBe(88);
  expect(sessJson.session.state?.leftPage).not.toBe(99);
  const pairsAfterStale = (await (await request.get('/api/pairs')).json()).pairs;
  const freshPairB = pairsAfterStale.find(p => p.id === pairB.id);
  expect(freshPairB.state.leftPage).not.toBe(99);

  let releaseSolo;
  const soloGate = new Promise(resolve => { releaseSolo = resolve; });
  await page.route('**/api/pdf?**', async route => {
    if (decodeURIComponent(route.request().url()).includes(`${f}/solo.pdf`)) await soloGate;
    await route.continue();
  });
  await page.goto('/?fresh=1');
  const waitSolo = page.waitForRequest(req => decodeURIComponent(req.url()).includes(`${f}/solo.pdf`));
  await page.locator('.library-file').filter({ hasText: 'solo.pdf' }).getByRole('button', { name: '左栏' }).click();
  await waitSolo;
  await page.locator(`.library-pair-card[data-pair-id="${pairB.id}"]`).click();
  await expect(page.locator('#pane-0 .filename')).toHaveText('b1.pdf');
  releaseSolo();
  await page.waitForTimeout(200);
  await expect(page.locator('#pane-0 .filename')).toHaveText('b1.pdf');

  expect(errors).toEqual([]);
});
