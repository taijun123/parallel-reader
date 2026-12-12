import { test, expect } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { pagePosition, topForPosition } from '../src/sync.js';

async function fixture(pages = 8, tall = false) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = pdf.addPage([595, tall ? 950 : 842]);
    page.drawText(`Parallel reading / page ${i + 1}`, { x: 45, y: page.getHeight() - 70, font, size: 23, color: rgb(0.15, 0.3, 0.23) });
    for (let n = 0; n < 27; n++) {
      page.drawText(`Line ${n + 1}. Research, evidence and careful reading.`, { x: 45, y: page.getHeight() - 120 - n * 22, font, size: 12 });
    }
  }
  return Buffer.from(await pdf.save());
}

async function createFolderAndImport(page, pane, file) {
  const folder = `case-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await page.locator('#folder-new').click();
  await page.locator('#new-folder-name').fill(folder);
  await page.locator('#new-folder-form button[type="submit"]').click();
  await expect(page.locator('#new-folder-dialog')).toBeHidden();
  await page.locator(`#pane-${pane} .file-input`).setInputFiles(file);
}

async function openPair(page, unequal = false) {
  await page.goto('/?fresh=1');
  for (let i = 0; i < 2; i++) {
    await createFolderAndImport(page, i, {
      name: `${i === 0 ? 'original' : 'translation'}.pdf`,
      mimeType: 'application/pdf',
      buffer: await fixture(unequal && i ? 12 : 8, unequal && i === 1),
    });
  }
  await expect(page.locator('#pane-0 .loading-state')).toBeHidden();
  await expect(page.locator('#pane-1 .loading-state')).toBeHidden();
  await expect(page.locator('#pane-0 canvas').first()).toBeVisible();
  await expect(page.locator('#pane-1 canvas').first()).toBeVisible();
  await page.waitForTimeout(450);
}

const top = (page, i) => page.locator(`#pane-${i} .viewer-container`).evaluate(e => e.scrollTop);
async function wheel(page, i, delta = 520) {
  await page.locator(`#pane-${i} .viewer-container`).hover();
  await page.mouse.wheel(0, delta);
  await page.waitForTimeout(350);
}

test('coordinate mapping supports page sizes, offsets and boundaries', () => {
  const pages = [{ top: 0, height: 800 }, { top: 820, height: 1000 }, { top: 1840, height: 600 }];
  for (const y of [0, 100, 820, 1300, 1900]) expect(topForPosition(pages, pagePosition(pages, y))).toBeCloseTo(y, 5);
  expect(topForPosition(pages, -2)).toBe(0);
  expect(topForPosition(pages, 100)).toBe(2440);
});

test('loads selectable PDFs and synchronizes scrolling in both directions', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await openPair(page);
  await expect(page.locator('#pane-0 .textLayer').first()).toContainText('Parallel reading');
  await wheel(page, 0);
  expect(await top(page, 0)).toBeGreaterThan(100);
  expect(Math.abs((await top(page, 0)) - (await top(page, 1)))).toBeLessThan(3);
  await wheel(page, 1);
  expect(Math.abs((await top(page, 0)) - (await top(page, 1)))).toBeLessThan(3);
  const before = await top(page, 0);
  await page.waitForTimeout(400);
  expect(await top(page, 0)).toBe(before);
  expect(errors).toEqual([]);
});

test('zoom synchronizes proportionally and can be controlled independently', async ({ page }) => {
  await openPair(page);
  expect(await page.locator('#pane-0 .viewer-container').evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  const left = page.getByRole('textbox', { name: '原文缩放百分比' });
  const right = page.getByRole('textbox', { name: '译文缩放百分比' });

  await left.fill('150%');
  await left.press('Tab');
  await expect(right).toHaveValue('150%');

  await page.getByRole('checkbox', { name: '同步缩放' }).uncheck();
  await right.fill('80%');
  await right.press('Tab');
  await expect(left).toHaveValue('150%');
  await expect(right).toHaveValue('80%');

  // 重新开启同步缩放时不强制突变现有比例，随后放大左栏时右栏按相对比例联动
  await page.getByRole('checkbox', { name: '同步缩放' }).check();
  await expect(left).toHaveValue('150%');
  await page.getByRole('button', { name: '放大原文' }).click();
  // 150% -> 160% (ratio = 160/150)，右栏 80% * (160/150) ≈ 85%
  await expect(left).toHaveValue('160%');
  await expect(right).toHaveValue('85%');
});

test('independent scrolling and alignment retain translation offset', async ({ page }) => {
  await openPair(page);
  await page.getByRole('checkbox', { name: '同步滚动' }).uncheck();
  const originalTop = await top(page, 0);
  await wheel(page, 1, 700);
  expect(await top(page, 0)).toBe(originalTop);
  await page.getByRole('button', { name: '对齐当前位置' }).click();
  await page.getByRole('checkbox', { name: '同步滚动' }).check();
  const offset = (await top(page, 1)) - (await top(page, 0));
  await wheel(page, 0, 350);
  expect(Math.abs((await top(page, 1)) - (await top(page, 0)) - offset)).toBeLessThan(3);
  const right = await top(page, 1);
  await page.keyboard.down('Alt');
  await wheel(page, 0, 200);
  await page.keyboard.up('Alt');
  expect(await top(page, 1)).toBe(right);
});

test('whole-document progress with unequal page counts and page jump', async ({ page }) => {
  await openPair(page, true);
  await page.getByLabel('滚动同步方式').selectOption('progress');
  await page.getByRole('spinbutton', { name: '原文页码' }).fill('4');
  await page.getByRole('spinbutton', { name: '原文页码' }).press('Tab');
  await page.waitForTimeout(400);
  const progress = await page.locator('.viewer-container').evaluateAll(es => es.map(e => e.scrollTop / (e.scrollHeight - e.clientHeight)));
  expect(progress[0]).toBeGreaterThan(0.2);
  expect(Math.abs(progress[0] - progress[1])).toBeLessThan(0.003);
});

test('invalid file recovery, replacement, close and responsive help', async ({ page }) => {
  await page.goto('/?fresh=1');
  await createFolderAndImport(page, 0, { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('invalid') });
  await expect(page.locator('#toast')).toContainText('无法识别');

  await openPair(page);
  await createFolderAndImport(page, 0, { name: 'replacement.pdf', mimeType: 'application/pdf', buffer: await fixture(2) });
  await expect(page.locator('#pane-0 .page-count')).toHaveText('/ 2');
  await expect(page.locator('#pane-0 .textLayer').first()).toContainText('Parallel reading');

  await page.getByRole('button', { name: '关闭原文', exact: true }).click();
  await expect(page.locator('#pane-0 .empty-state')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '使用说明' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: '开始阅读' }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('reading mode expands both panes and preserves reading position and synchronization', async ({ page }) => {
  await openPair(page);
  await wheel(page, 0, 700);
  const originalTop = await top(page, 0);
  const before = await page.locator('#pane-0 .viewer-container').boundingBox();
  const zoom = await page.locator('#pane-0 .zoom-input').inputValue();

  await page.locator('#reading-mode').click();
  await expect(page.locator('.app-header')).toBeHidden();
  for (const selector of ['.pane-heading', '.pane-tools']) {
    for (const el of await page.locator(selector).all()) await expect(el).toBeHidden();
  }
  const after = await page.locator('#pane-0 .viewer-container').boundingBox();
  expect(after.height - before.height).toBeGreaterThan(120);
  expect(Math.abs((await top(page, 0)) - originalTop)).toBeLessThan(3);
  expect(await page.locator('#pane-0 .zoom-input').inputValue()).toBe(zoom);

  await wheel(page, 1, 300);
  expect(Math.abs((await top(page, 0)) - (await top(page, 1)))).toBeLessThan(3);

  await page.keyboard.press('Escape');
  await expect(page.locator('.app-header')).toBeVisible();
  await expect(page.locator('#exit-reading-mode')).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#reading-mode').click();
  await expect(page.locator('#exit-reading-mode')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole('button', { name: '退出阅读模式' }).click();
  await expect(page.locator('.app-header')).toBeVisible();
});

test('Ctrl+wheel zooms around pointer position in both panes and supports Alt independent zoom', async ({ page }) => {
  await openPair(page);
  const leftZoom = page.getByRole('textbox', { name: '原文缩放百分比' });
  const rightZoom = page.getByRole('textbox', { name: '译文缩放百分比' });
  await leftZoom.fill('140%');
  await leftZoom.press('Tab');
  await page.waitForTimeout(250);

  const samplePoint = (paneId, normX, normY) => page.evaluate(({ id, nx, ny }) => {
    const c = document.querySelector(`#pane-${id} .viewer-container`);
    const cr = c.getBoundingClientRect();
    const cx = cr.left + cr.width * nx;
    const cy = cr.top + cr.height * ny;
    const pages = [...c.querySelectorAll('.page')];
    for (let i = 0; i < pages.length; i++) {
      const pr = pages[i].getBoundingClientRect();
      if (cy >= pr.top && cy <= pr.bottom) {
        return { page: i, relX: (cx - pr.left) / pr.width, relY: (cy - pr.top) / pr.height, cx, cy };
      }
    }
    return null;
  }, { id: paneId, nx: normX, ny: normY });

  const pointPixelAfter = (paneId, snap, normX, normY) => page.evaluate(({ id, s, nx, ny }) => {
    const c = document.querySelector(`#pane-${id} .viewer-container`);
    const cr = c.getBoundingClientRect();
    const pr = c.querySelectorAll('.page')[s.page].getBoundingClientRect();
    return {
      dx: (pr.left + s.relX * pr.width) - (cr.left + cr.width * nx),
      dy: (pr.top + s.relY * pr.height) - (cr.top + cr.height * ny),
    };
  }, { id: paneId, s: snap, nx: normX, ny: normY });

  const nx = 0.78;
  const ny = 0.72;
  const snap0 = await samplePoint(0, nx, ny);
  const snap1 = await samplePoint(1, nx, ny);
  expect(snap0).toBeTruthy();
  expect(snap1).toBeTruthy();

  // 使用与真实缩放中心一致的视口坐标悬停并按住 Ctrl 滚轮放大
  await page.mouse.move(snap0.cx, snap0.cy);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(200);
  await page.keyboard.up('Control');

  await expect(leftZoom).toHaveValue('154%');
  await expect(rightZoom).toHaveValue('154%');
  const errIn0 = await pointPixelAfter(0, snap0, nx, ny);
  const errIn1 = await pointPixelAfter(1, snap1, nx, ny);
  expect(Math.abs(errIn0.dx)).toBeLessThanOrEqual(2);
  expect(Math.abs(errIn0.dy)).toBeLessThanOrEqual(2);
  expect(Math.abs(errIn1.dx)).toBeLessThanOrEqual(2);
  expect(Math.abs(errIn1.dy)).toBeLessThanOrEqual(2);

  // 滚轮缩小同样应围绕同一位置缩回且无漂移
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(200);
  await page.keyboard.up('Control');
  await expect(leftZoom).toHaveValue('140%');
  const errOut0 = await pointPixelAfter(0, snap0, nx, ny);
  const errOut1 = await pointPixelAfter(1, snap1, nx, ny);
  expect(Math.abs(errOut0.dx)).toBeLessThanOrEqual(2);
  expect(Math.abs(errOut0.dy)).toBeLessThanOrEqual(2);
  expect(Math.abs(errOut1.dx)).toBeLessThanOrEqual(2);
  expect(Math.abs(errOut1.dy)).toBeLessThanOrEqual(2);

  // Alt + Ctrl + 滚轮仅在左栏生效，右栏缩放与滚动不变
  const rightBefore = await page.locator('#pane-1 .viewer-container').evaluate(el => ({
    top: el.scrollTop,
    left: el.scrollLeft,
  }));
  await page.keyboard.down('Alt');
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(200);
  await page.keyboard.up('Control');
  await page.keyboard.up('Alt');

  await expect(leftZoom).toHaveValue('154%');
  await expect(rightZoom).toHaveValue('140%');
  const rightAfter = await page.locator('#pane-1 .viewer-container').evaluate(el => ({
    top: el.scrollTop,
    left: el.scrollLeft,
  }));
  expect(rightAfter).toEqual(rightBefore);
});

test('Ctrl+wheel supports continuous trackpad pinch steps and avoids drift at zoom bounds', async ({ page }) => {
  await openPair(page);
  const leftZoom = page.getByRole('textbox', { name: '原文缩放百分比' });
  await leftZoom.fill('100%');
  await leftZoom.press('Tab');
  await page.waitForTimeout(150);

  // 模拟触控板小幅捏合 deltaY = -5（约 2% 平滑变化，而非鼠标滚轮的 10%）
  await page.locator('#pane-0 .viewer-container').evaluate(c => {
    const r = c.getBoundingClientRect();
    c.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -5,
      clientX: r.left + r.width * 0.65,
      clientY: r.top + r.height * 0.5,
    }));
  });
  await page.waitForTimeout(150);
  await expect(leftZoom).toHaveValue('102%');

  // 已达到 400% 上限时继续 Ctrl+滚轮放大，不应导致滚动位置漂移
  await leftZoom.fill('400%');
  await leftZoom.press('Tab');
  await page.waitForTimeout(200);
  await page.locator('#pane-0 .viewer-container').evaluate(c => {
    c.scrollTop = 180;
    c.scrollLeft = 120;
  });
  const locked = await page.locator('#pane-0 .viewer-container').evaluate(c => ({ top: c.scrollTop, left: c.scrollLeft }));
  await page.locator('#pane-0 .viewer-container').evaluate(c => {
    const r = c.getBoundingClientRect();
    c.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -100,
      clientX: r.left + r.width * 0.8,
      clientY: r.top + r.height * 0.8,
    }));
  });
  await page.waitForTimeout(150);
  await expect(leftZoom).toHaveValue('400%');
  const afterClamp = await page.locator('#pane-0 .viewer-container').evaluate(c => ({ top: c.scrollTop, left: c.scrollLeft }));
  expect(afterClamp).toEqual(locked);
});
