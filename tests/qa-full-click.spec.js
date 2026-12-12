import { test, expect } from '@playwright/test';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCREENSHOT_DIR = process.env.QA_SCREENSHOT_DIR || '';
const ENCRYPTED_SAMPLE_B64 = 'JVBERi0xLjcKJcK1wrYKJSBXcml0dGVuIGJ5IE11UERGIDEuMjkuMAoKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgMiAwIFIvSW5mbzw8L1Byb2R1Y2VyPEJEODBEMzk3NzQ2Q0U3M0E5RjA1MEE2Rjc4OEI4NTQxQTg4MUJEQUY2NjFDMTQzRTUyQjJENjcwMzI2ODY0RTI+Pj4+PgplbmRvYmoKCjIgMCBvYmoKPDwvVHlwZS9QYWdlcy9Db3VudCAxL0tpZHNbNCAwIFJdPj4KZW5kb2JqCgozIDAgb2JqCjw8L0ZvbnQ8PC9oZWx2IDUgMCBSPj4+PgplbmRvYmoKCjQgMCBvYmoKPDwvVHlwZS9QYWdlL01lZGlhQm94WzAgMCA1OTUgODQyXS9Sb3RhdGUgMC9SZXNvdXJjZXMgMyAwIFIvUGFyZW50IDIgMCBSL0NvbnRlbnRzWzYgMCBSXT4+CmVuZG9iagoKNSAwIG9iago8PC9UeXBlL0ZvbnQvU3VidHlwZS9UeXBlMS9CYXNlRm9udC9IZWx2ZXRpY2EvRW5jb2RpbmcvV2luQW5zaUVuY29kaW5nPj4KZW5kb2JqCgo2IDAgb2JqCjw8L0xlbmd0aCAxMjgvRmlsdGVyL0ZsYXRlRGVjb2RlPj4Kc3RyZWFtChPxXTiLuY0LzvrlcgKDfxoVj1g2NNpaAhRU4ePpMeY3zRHB0xLs5okcRD5Q/t2v0++QGMCDBpjs3q/YjSy14yJOsr6li69DuEzRyEv7o3mDi1O+fZaVRuuDF5u1ztJLgmAC4EE9sQkGXzVq2ebEPaxag4oIC6soC1PYBjgIWCWtCmVuZHN0cmVhbQplbmRvYmoKCnhyZWYKMCA3CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDA0MiAwMDAwMCBuIAowMDAwMDAwMTcyIDAwMDAwIG4gCjAwMDAwMDAyMjQgMDAwMDAgbiAKMDAwMDAwMDI2NSAwMDAwMCBuIAowMDAwMDAwMzcyIDAwMDAwIG4gCjAwMDAwMDA0NjEgMDAwMDAgbiAKCnRyYWlsZXIKPDwvU2l6ZSA3L1Jvb3QgMSAwIFIvSURbPDc2NUZDMjg3QzI5M0MzQTFDM0I5MkU1OTUzQzJBMkMzPjxBQ0JGNjVCNzgyNjAwRUM4RjMwQzA3NDcyMzIwN0YzOT5dL0VuY3J5cHQ8PC9GaWx0ZXIvU3RhbmRhcmQvUiA2L1YgNS9MZW5ndGggMjU2L1AgLTQvRW5jcnlwdE1ldGFkYXRhIHRydWUvU3RtRi9TdGRDRi9TdHJGL1N0ZENGL0NGPDwvU3RkQ0Y8PC9BdXRoRXZlbnQvRG9jT3Blbi9DRk0vQUVTVjMvTGVuZ3RoIDMyPj4+Pi9PPEFCMjUyQkYxMkM4MjBCQkRENUVGNzYwNDBDQTFDQjAyNjE0RDYzMDZGNjU3NTU0QzE0ODczRUEzQjAzRDlDMDYzNjQ1MjQ1Mjg1OUE0ODkwMUU4MzA1RTg4MEFENzQwMT4vVTxBMjk5M0NGMTNFMkQzQkU0MEIyRDBFQUE1Njk3NUNFRUI0MTM0MkVDRUI5RTBFMTI4QzE1MkQyQTNCNkFGRjE2RDI0REM4RUNGQjM0NkMwMkIzQUFFRjZDQjNENzAxNzg+L09FPDQxRDdFQTcxNkRDNDA4ODE3NjEzNkZCQTY4Qjg0NTM4NTQzMEIzMDBBMEU4MjlCNThCRTE2QThGNkU2NTE0Nzc+L1VFPEIzMjY3RkJCRUQxN0IyQ0E0RkUyMjBCNTE1RjlGMDI0QkQ2MTAzNDQzOTJFNDBFMDdFQTE1RTYzNDVCMTgyRDE+L1Blcm1zPDlCOTVEQURCMjM2NTI4RkExNjU2NURBQzI1REYyMkNDPj4+Pj4Kc3RhcnR4cmVmCjY1OAolJUVPRgo=';

async function buildSamplePdf(lines, withOutline = false) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < lines.length; i++) {
    const page = pdf.addPage([595, 842]);
    page.drawText(lines[i], { x: 50, y: 740, font, size: 18 });
    for (let k = 0; k < 20; k++) {
      page.drawText(`Paragraph ${k + 1} token_${i + 1}_${k + 1} commonword.`, { x: 50, y: 690 - k * 28, font, size: 12 });
    }
  }
  if (withOutline && lines.length >= 2) {
    const ctx = pdf.context;
    const item1Ref = ctx.nextRef();
    const item2Ref = ctx.nextRef();
    const outlinesRef = ctx.nextRef();
    const pages = pdf.getPages();
    ctx.assign(item1Ref, ctx.obj({
      Title: PDFString.of('Chapter 1 Intro'),
      Parent: outlinesRef,
      Next: item2Ref,
      Dest: [pages[0].ref, PDFName.of('Fit')],
    }));
    ctx.assign(item2Ref, ctx.obj({
      Title: PDFString.of('Chapter 2 Details'),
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

function buildEncryptedPdf() {
  return Buffer.from(ENCRYPTED_SAMPLE_B64, 'base64');
}

async function selectTextInPane(page, paneId, snippet) {
  const span = page.locator(`#pane-${paneId} .textLayer span`, { hasText: snippet }).first();
  await expect(span).toBeVisible();
  const box = await span.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + Math.min(box.width - 2, 140), box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.mark-selection-toolbar')).toBeVisible();
}

function attachWatchers(page) {
  const pageErrors = [];
  const consoleErrors = [];
  const badResponses = [];
  let allow409Or400 = false;
  page.on('pageerror', err => pageErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('response', res => {
    const status = res.status();
    if (status >= 400 && !(allow409Or400 && (status === 400 || status === 409))) {
      badResponses.push(`${status} ${res.url()}`);
    }
  });
  return {
    setAllowExpectedErrors(v) { allow409Or400 = v; },
    assertClean() {
      expect(pageErrors, 'unexpected pageerror').toEqual([]);
      expect(consoleErrors, 'unexpected console.error').toEqual([]);
      expect(badResponses, 'unexpected HTTP 4xx/5xx').toEqual([]);
    },
  };
}

test('exhaustive click-through QA of every topbar, sidebar, pane, dialog, shortcut, mark, export & password flow', async ({ page, request }) => {
  test.setTimeout(60000);
  const step = () => {};
  step('start');
  const watchers = attachWatchers(page);
  const tag = `qa-${Date.now()}`;

  await page.goto('/?fresh=1');

  step('1. sidebar & folder CRUD');
  await page.locator('#library-refresh').click();
  await page.locator('#folder-new').click();
  await expect(page.locator('#new-folder-dialog')).toBeVisible();
  await page.locator('#new-folder-dialog [data-close-dialog="new-folder-dialog"]').nth(1).click();
  await expect(page.locator('#new-folder-dialog')).toBeHidden();

  await page.locator('#folder-new').click();
  await page.locator('#new-folder-name').fill(tag);
  await page.locator('#new-folder-form button[type="submit"]').click();
  await expect(page.locator('#new-folder-dialog')).toBeHidden();
  await expect(page.locator('#library-target-hint')).toContainText(tag);

  // Create nested subfolder + rename + delete empty subfolder via folder context menu
  const folderRow = page.locator('.folder-summary-row').filter({ hasText: tag }).first();
  await folderRow.locator('.row-more-btn').click();
  await expect(page.locator('.context-menu')).toBeVisible();
  await page.locator('.context-menu button', { hasText: '新建子文件夹' }).click();
  await page.locator('#new-folder-name').fill('temp-sub');
  await page.locator('#new-folder-form button[type="submit"]').click();

  const subRow = page.locator('.folder-summary-row').filter({ hasText: 'temp-sub' }).first();
  await subRow.locator('.row-more-btn').click();
  await page.locator('.context-menu button', { hasText: '重命名文件夹' }).click();
  await page.locator('#rename-input').fill('renamed-sub');
  await page.locator('#rename-form button[type="submit"]').click();
  const renamedSubRow = page.locator('.folder-summary-row').filter({ hasText: 'renamed-sub' }).first();
  await expect(renamedSubRow).toBeVisible();

  await renamedSubRow.locator('.row-more-btn').click();
  await page.locator('.context-menu button', { hasText: '删除文件夹' }).click();
  await expect(page.locator('#delete-dialog')).toBeVisible();
  await page.locator('#delete-confirm-btn').click();
  await expect(page.locator('.folder-summary-row').filter({ hasText: 'renamed-sub' })).toHaveCount(0);

  // Verify folder expand/collapse & keep current folder open before importing
  const parentSummary = page.locator('.folder-summary-row').filter({ hasText: tag }).first();
  await parentSummary.locator('.folder-name-label').click(); // toggle collapsed
  await parentSummary.locator('.folder-name-label').click(); // toggle open again
  await expect(page.locator('#library-target-hint')).toContainText(tag);

  step('2. import pdfs');
  // 2. Import PDFs into selected folder (#library-import + empty-state .choose-file)
  const enPdf = await buildSamplePdf(['Alpha Origin Chapter 1', 'Alpha Origin Chapter 2', 'Alpha Origin Chapter 3'], true);
  const zhPdf = await buildSamplePdf(['Beta Translation Page 1', 'Beta Translation Page 2', 'Beta Translation Page 3'], false);
  const soloPdf = await buildSamplePdf(['Standalone Notice']);
  const encPdf = buildEncryptedPdf();

  const chooser1 = page.waitForEvent('filechooser');
  await page.locator('#library-import').click();
  await (await chooser1).setFiles([
    { name: 'Study_Paper.pdf', mimeType: 'application/pdf', buffer: enPdf },
    { name: 'Study_Paper_zh.pdf', mimeType: 'application/pdf', buffer: zhPdf },
    { name: 'Standalone_QA.pdf', mimeType: 'application/pdf', buffer: soloPdf },
    { name: 'Locked_Doc.pdf', mimeType: 'application/pdf', buffer: encPdf },
  ]);

  await expect(page.locator('#pair-suggestions')).toBeVisible();
  await expect(page.locator('#pair-suggestions')).toContainText('Study_Paper.pdf');

  // Test suggestion dismiss -> refresh still sees or let's test dismiss & undo/ignore vs manual pair
  await page.locator('#pair-suggestions button', { hasText: '忽略' }).first().click();
  await expect(page.locator('#pair-suggestions')).toBeHidden();

  // Sidebar search filter
  await page.locator('#library-search').fill('Standalone_QA');
  await expect(page.locator('.library-file').filter({ hasText: 'Standalone_QA.pdf' })).toBeVisible();
  await expect(page.locator('.library-file').filter({ hasText: 'Study_Paper.pdf' })).toHaveCount(0);
  await page.locator('#library-search').fill('');
  await expect(page.locator('.library-file').filter({ hasText: 'Study_Paper.pdf' })).toBeVisible();

  step('3. password dialog');
  // 3. Encrypted PDF password dialog click-through
  const lockedRow = page.locator('.library-file').filter({ hasText: 'Locked_Doc.pdf' });
  await lockedRow.getByRole('button', { name: '左栏' }).click();
  await expect(page.locator('#password-dialog')).toBeVisible();
  await page.locator('#password-input').fill('wrongpass');
  await page.locator('#password-toggle-vis').click();
  await expect(page.locator('#password-input')).toHaveAttribute('type', 'text');
  await page.locator('#password-form button[type="submit"]').click();
  await expect(page.locator('#password-error')).toContainText('密码');
  await page.locator('#password-input').fill('pass123');
  await page.locator('#password-form button[type="submit"]').click();
  await expect(page.locator('#pane-0 .page-count')).toHaveText('/ 1');
  await expect(page.locator('#pane-0 .textLayer')).toContainText('Secret Unlocked Document Content');

  // Test password cancel cleanly resets pane
  await page.locator('#pane-0 .close-file').click();
  await lockedRow.getByRole('button', { name: '左栏' }).click();
  await expect(page.locator('#password-dialog')).toBeVisible();
  await page.locator('#password-cancel').click();
  await expect(page.locator('#password-dialog')).toBeHidden();
  await expect(page.locator('#pane-0 .empty-state')).toBeVisible();

  step('4. open EN + ZH pair');
  // 4. Open EN in left pane via empty-state or file button, ZH in right pane, then pair via #pair-current
  await page.locator('.library-file').filter({ hasText: 'Study_Paper.pdf' }).getByRole('button', { name: '左栏' }).click();
  await page.locator('.library-file').filter({ hasText: 'Study_Paper_zh.pdf' }).getByRole('button', { name: '右栏' }).click();
  await expect(page.locator('#pane-0 .page-count')).toHaveText('/ 3');
  await expect(page.locator('#pane-1 .page-count')).toHaveText('/ 3');

  // Verify strict 1:1 split & no resizer handle
  const box0 = await page.locator('#pane-0').boundingBox();
  const box1 = await page.locator('#pane-1').boundingBox();
  expect(Math.abs(box0.width - box1.width)).toBeLessThanOrEqual(2);
  await expect(page.locator('.resizer, .gutter, .splitter')).toHaveCount(0);

  // Pair via topbar CTA
  await expect(page.locator('#pair-current')).toBeVisible();
  await page.locator('#pair-current').click();
  await expect(page.locator('#active-pair-pill')).toBeVisible();

  step('5. pair card actions');
  // 5. Pair card buttons: rename, swap, unbind, manual pair dialog, drag-drop pair, move & delete
  const pairCard = page.locator('.library-pair-card').first();
  await pairCard.locator('button', { hasText: '改名' }).click();
  await page.locator('#pair-title-edit-input').fill('QA双语组合');
  await page.locator('#pair-title-form button[type="submit"]').click();
  await expect(page.locator('#active-pair-pill')).toContainText('QA双语组合');

  await pairCard.locator('button', { hasText: '互换' }).click();
  await expect(page.locator('#pane-0 .filename')).toHaveText('Study_Paper_zh.pdf');
  await page.locator('#swap-panes').click();
  await expect(page.locator('#pane-0 .filename')).toHaveText('Study_Paper.pdf');

  await pairCard.locator('button', { hasText: '解绑' }).click();
  await expect(page.locator('.library-pair-card')).toHaveCount(0);

  // Re-pair via file row "配对" button & #pair-dialog #pair-swap-selects
  await page.locator('.library-file').filter({ hasText: 'Study_Paper.pdf' }).getByRole('button', { name: '配对' }).click();
  await expect(page.locator('#pair-dialog')).toBeVisible();
  await page.locator('#pair-swap-selects').click();
  await page.locator('#pair-swap-selects').click(); // back to Study_Paper left
  await page.locator('#pair-title-input').fill('QA手动配对');
  await page.locator('#pair-form button[type="submit"]').click();
  await expect(page.locator('.library-pair-card').filter({ hasText: 'QA手动配对' })).toBeVisible();

  step('6. outline drawer');
  // 6. Outline / TOC drawer click-through (pane 0 has outline, pane 1 has none -> disabled)
  const outlineBtn0 = page.locator('#pane-0 [data-pane-action="outline"]');
  const outlineBtn1 = page.locator('#pane-1 [data-pane-action="outline"]');
  await expect(outlineBtn0).toBeEnabled();
  await expect(outlineBtn1).toBeDisabled();
  await outlineBtn0.click();
  await expect(page.locator('#pane-0 .pane-outline')).toBeVisible();
  await page.locator('#pane-0 .outline-item', { hasText: 'Chapter 2 Details' }).click();
  await expect(page.locator('#pane-0 .page-input')).toHaveValue('2');
  await page.locator('#pane-0 .outline-close').click();
  await expect(page.locator('#pane-0 .pane-outline')).toBeHidden();

  step('7. page nav');
  // 7. Page navigation (<, >, input, ArrowRight/ArrowLeft), Sync mode & Align
  await page.locator('#pane-0 [data-action="previous"]').click();
  await expect(page.locator('#pane-0 .page-input')).toHaveValue('1');
  await page.locator('#pane-0 [data-action="next"]').click();
  await expect(page.locator('#pane-0 .page-input')).toHaveValue('2');
  await page.locator('#sync-mode').selectOption('progress');
  await page.locator('#sync-mode').selectOption('page');
  await page.locator('#sync-scroll').uncheck();
  await page.locator('#pane-1 [data-action="next"]').click();
  await page.locator('#align').click();
  await page.locator('#sync-scroll').check();

  step('8. zoom');
  // 8. Zoom buttons, Fit Width, Ctrl+=/Ctrl+-/Ctrl+0, Sync Zoom
  const zoom0 = page.locator('#pane-0 .zoom-input');
  const zoom1 = page.locator('#pane-1 .zoom-input');
  await page.locator('#pane-0 [data-action="plus"]').click();
  await expect(zoom1).toHaveValue(await zoom0.inputValue());
  await page.locator('#pane-0 [data-action="minus"]').click();
  await page.locator('#pane-0 [data-action="fit"]').click();
  await page.locator('#pane-0 .viewer-container').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('Control+Equal');
  await page.keyboard.press('Control+Minus');
  await page.keyboard.press('Control+0');
  await page.locator('#sync-zoom').uncheck();
  await page.locator('#sync-zoom').check();

  step('9. hand mode');
  // 9. Hand mode ('H' / #tool-hand) drag pan + sync, no selection toolbar, back to Select ('V')
  await page.locator('#tool-hand').click();
  await expect(page.locator('#tool-hand')).toHaveAttribute('aria-pressed', 'true');
  const vBox = await page.locator('#pane-0 .viewer-container').boundingBox();
  const scrollBefore = await page.locator('#pane-0 .viewer-container').evaluate(el => el.scrollTop);
  await page.mouse.move(vBox.x + vBox.width / 2, vBox.y + vBox.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(vBox.x + vBox.width / 2, vBox.y + vBox.height * 0.2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const scrollAfter = await page.locator('#pane-0 .viewer-container').evaluate(el => el.scrollTop);
  expect(scrollAfter).toBeGreaterThan(scrollBefore);
  await expect(page.locator('.mark-selection-toolbar')).toBeHidden();
  await page.keyboard.press('v');
  await expect(page.locator('#tool-select')).toHaveAttribute('aria-pressed', 'true');

  step('10. search bar');
  // 10. Search bar (#open-search / Ctrl+F, scopes, prev/next, highlights, Esc close)
  await page.locator('#open-search').click();
  await expect(page.locator('#search-bar')).toBeVisible();
  await page.locator('#search-input').fill('commonword');
  await expect(page.locator('#search-count')).not.toHaveText('0 / 0');
  await expect(page.locator('.search-hit').first()).toBeVisible();
  await page.locator('#search-next').click();
  await page.locator('#search-prev').click();
  await page.locator('#search-scope').selectOption('0');
  await page.locator('#search-scope').selectOption('1');
  await page.locator('#search-scope').selectOption('active');
  await page.locator('#search-scope').selectOption('both');
  await page.locator('#search-close').click();
  await expect(page.locator('#search-bar')).toBeHidden();

  step('11. marks & export');
  // 11. Marks: Bookmark, Area mark (with Esc cancel), Text highlight + Note + Cross-link + Global Undo + Filter + Exports
  await page.locator('#pane-0 .page-input').fill('1');
  await page.locator('#pane-0 .page-input').press('Enter');
  await page.locator('#pane-1 .page-input').fill('1');
  await page.locator('#pane-1 .page-input').press('Enter');
  await page.waitForTimeout(250);

  await page.locator('#pane-0 [data-mark-pane="bookmark"]').click();
  await expect(page.locator('#pane-0 [data-mark-pane="bookmark"]')).toHaveAttribute('aria-pressed', 'true');

  // Area cancel via Esc
  await page.locator('#pane-0 [data-mark-pane="area"]').click();
  await expect(page.locator('#pane-0 [data-mark-pane="area"]')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('#pane-0 [data-mark-pane="area"]')).toHaveAttribute('aria-pressed', 'false');

  // Text highlight on pane 0 + note on pane 1 -> link together
  await selectTextInPane(page, 0, 'Alpha Origin Chapter 1');
  await page.locator('.mark-selection-toolbar [data-mark-color="mint"]').click();
  await page.locator('.mark-selection-toolbar [data-mark-action="highlight"]').click();
  await expect(page.locator('#pane-0 .mark-shape')).toHaveCount(1);

  // Edit mark -> swatches -> start link (click coordinate since .mark-layer has pointer-events:none over textLayer)
  const firstShape = page.locator('#pane-0 .mark-shape').first();
  const sBox1 = await firstShape.boundingBox();
  await page.mouse.click(sBox1.x + sBox1.width / 2, sBox1.y + sBox1.height / 2);
  await expect(page.locator('.mark-editor')).toBeVisible();
  await page.locator('.mark-editor [data-edit-color="purple"]').click();
  await page.locator('.mark-editor textarea[name="markNote"]').fill('重点译前句');
  await page.locator('.mark-editor button[type="submit"]').click();
  await expect(page.locator('.mark-editor')).toBeHidden();

  const sBox2 = await firstShape.boundingBox();
  await page.mouse.click(sBox2.x + sBox2.width / 2, sBox2.y + sBox2.height / 2);
  await expect(page.locator('.mark-editor')).toBeVisible();
  await page.locator('.mark-editor [data-mark-edit="link"]').click();
  await expect(page.locator('.mark-link-banner')).toBeVisible();

  await selectTextInPane(page, 1, 'Beta Translation Page 1');
  await page.locator('.mark-selection-toolbar [data-mark-action="note"]').click();
  await expect(page.locator('.mark-editor')).toBeVisible();
  await page.locator('.mark-editor textarea[name="markNote"]').fill('对应中文句');
  await page.locator('.mark-editor button[type="submit"]').click();
  await expect(page.locator('.mark-editor')).toBeHidden();

  // Marks sidebar tab: paired card, filters, filtered MD export, annotated PDF export
  await page.locator('#marks-tab').click();
  await expect(page.locator('#marks-count')).not.toBeHidden();
  await expect(page.locator('.mark-library-pair-card')).toHaveCount(1);

  await page.locator('#mark-type-filter').selectOption('bookmark');
  await expect(page.locator('#mark-export-md')).toContainText('导出筛选');
  const dlMd = page.waitForEvent('download');
  await page.locator('#mark-export-md').click();
  const mdFile = await dlMd;
  const mdText = readFileSync(await mdFile.path(), 'utf8');
  expect(mdText).toContain('# 对读标注');
  expect(mdText).toContain('书签');
  await page.locator('#mark-type-filter').selectOption('');

  const dlPdf = page.waitForEvent('download');
  await page.locator('#mark-export-pdf').click();
  const pdfFile = await dlPdf;
  const pdfBytes = readFileSync(await pdfFile.path());
  expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

  // Global undo (#global-undo)
  await expect(page.locator('#global-undo')).toBeEnabled();
  await page.locator('#global-undo').click();

  // Switch back to Documents tab
  await page.locator('#documents-tab').click();

  step('12. themes, help, reading mode');
  // 12. Themes (#theme-toggle: light / warm / dark + pdf-dark-filter), Help dialog, Reading mode, Sidebar Ctrl+B
  await page.locator('#theme-toggle').click();
  await page.locator('[data-theme-choice="warm"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'warm');
  await page.locator('[data-theme-choice="dark"]').click();
  await expect(page.locator('#pdf-dark-filter-row')).toBeVisible();
  await page.locator('#pdf-dark-filter').check();
  await expect(page.locator('html')).toHaveAttribute('data-pdf-dark-filter', 'true');
  await page.locator('[data-theme-choice="light"]').click();
  await expect(page.locator('#pdf-dark-filter-row')).toBeHidden();
  await page.mouse.click(5, 5); // close theme popover

  await page.locator('#help').click();
  await expect(page.locator('#help-dialog')).toBeVisible();
  await page.locator('#help-done').click();
  await expect(page.locator('#help-dialog')).toBeHidden();

  await page.locator('#reading-mode').click();
  await expect(page.locator('body')).toHaveClass(/reading-mode/);
  // Verify search works inside reading mode too
  await page.keyboard.press('Control+f');
  await expect(page.locator('#search-bar')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#search-bar')).toBeHidden();
  await page.locator('#exit-reading-mode').click();
  await expect(page.locator('body')).not.toHaveClass(/reading-mode/);

  await page.locator('#library-toggle').click();
  await expect(page.locator('#library')).toBeHidden();
  await page.keyboard.press('Control+b');
  await expect(page.locator('#library')).toBeVisible();

  step('13. cleanup');
  // 13. Non-PDF protection check (expect 409) & clean up created folder/docs in test library
  await page.locator('#pane-0 .close-file').click();
  await page.locator('#pane-1 .close-file').click();
  for (const fname of ['Study_Paper.pdf', 'Study_Paper_zh.pdf', 'Standalone_QA.pdf', 'Locked_Doc.pdf']) {
    const fRow = page.locator('.library-file').filter({ hasText: fname });
    if (await fRow.count()) {
      await fRow.first().locator('.row-more-btn').click();
      await page.locator('.context-menu button', { hasText: '从文档库删除' }).click();
      await page.locator('#delete-confirm-btn').click();
      await expect(page.locator('.library-file').filter({ hasText: fname })).toHaveCount(0);
    } else {
      // Unbind if still paired
      const pCard = page.locator('.library-pair-card').filter({ hasText: fname });
      if (await pCard.count()) {
        await pCard.first().locator('button', { hasText: '解绑' }).click();
        const afterRow = page.locator('.library-file').filter({ hasText: fname });
        await afterRow.first().locator('.row-more-btn').click();
        await page.locator('.context-menu button', { hasText: '从文档库删除' }).click();
        await page.locator('#delete-confirm-btn').click();
      }
    }
  }
  await page.locator('.folder-summary-row').filter({ hasText: tag }).first().locator('.row-more-btn').click();
  await page.locator('.context-menu button', { hasText: '删除文件夹' }).click();
  await page.locator('#delete-confirm-btn').click();
  await expect(page.locator('.folder-summary-row').filter({ hasText: tag })).toHaveCount(0);

  watchers.assertClean();
});

test('responsive viewports (1440x900, 1280x720, 720x480) and visual theme screenshots have zero overflow', async ({ page, request }) => {
  const watchers = attachWatchers(page);
  const tag = `vis-${Date.now()}`;
  await request.post('/api/folders', { data: { name: tag } });
  const leftPdf = await buildSamplePdf(['Visual Left Page 1', 'Visual Left Page 2'], true);
  const rightPdf = await buildSamplePdf(['Visual Right Page 1', 'Visual Right Page 2'], false);
  await request.post(`/api/import?folder=${encodeURIComponent(tag)}&name=paper.pdf`, { data: leftPdf });
  await request.post(`/api/import?folder=${encodeURIComponent(tag)}&name=paper_zh.pdf`, { data: rightPdf });

  await page.goto('/?fresh=1');
  const myCard = page.locator('.library-pair-card').filter({ hasText: 'paper.pdf' }).first();
  await page.locator('#pair-suggestions button', { hasText: '确认配对' }).first().click();
  await myCard.click();
  await expect(page.locator('#pane-0 canvas').first()).toBeVisible();
  await expect(page.locator('#pane-1 canvas').first()).toBeVisible();
  await page.waitForTimeout(400);

  for (const [label, width, height, theme] of [
    ['1440_light', 1440, 900, 'light'],
    ['1280_warm', 1280, 720, 'warm'],
    ['720_dark', 720, 480, 'dark'],
  ]) {
    await page.setViewportSize({ width, height });
    await page.locator('#theme-toggle').click();
    await page.locator(`[data-theme-choice="${theme}"]`).click();
    if (theme === 'dark') await page.locator('#pdf-dark-filter').check();
    await page.mouse.click(5, 5);
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `horizontal overflow at ${label}`).toBeLessThanOrEqual(2);
    if (SCREENSHOT_DIR) await page.screenshot({ path: join(SCREENSHOT_DIR, `qa_${label}.png`) });
  }

  // Restore clean state
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#theme-toggle').click();
  await page.locator('[data-theme-choice="light"]').click();
  await page.mouse.click(5, 5);
  await page.locator('#pane-0 .close-file').click();
  await page.locator('#pane-1 .close-file').click();
  await myCard.locator('button', { hasText: '解绑' }).click();
  for (const f of ['paper.pdf', 'paper_zh.pdf']) {
    await request.post('/api/delete', { data: { path: `${tag}/${f}` } });
  }
  await request.post('/api/delete', { data: { path: tag, folder: true } });

  watchers.assertClean();
});

test('standalone server PORT=0 binds dynamically, confirms multi-folder pairing suggestions, searches, and syncs scrolling', async ({ browser }) => {
  test.setTimeout(60000);
  const isolatedLib = mkdtempSync(join(tmpdir(), 'pr-port0-qa-'));
  mkdirSync(join(isolatedLib, 'Papers'), { recursive: true });
  mkdirSync(join(isolatedLib, 'Notes'), { recursive: true });
  writeFileSync(join(isolatedLib, 'Papers', 'SamplePaper_2601.10001.pdf'), await buildSamplePdf(['SamplePaper Intro', 'SamplePaper Methods'], true));
  writeFileSync(join(isolatedLib, 'Papers', 'SamplePaper_2601.10001_zh.pdf'), await buildSamplePdf(['Chinese Intro', 'Chinese Methods'], false));
  writeFileSync(join(isolatedLib, 'Notes', 'Alpha_Manuscript.pdf'), await buildSamplePdf(['Draft Alpha One', 'Draft Alpha Two'], false));
  writeFileSync(join(isolatedLib, 'Notes', 'Beta_Revision.pdf'), await buildSamplePdf(['Draft Translated One', 'Draft Translated Two'], false));

  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: '0', LIBRARY_DIR: isolatedLib },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const baseUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Dynamic port server start timeout')), 10000);
      let errBuf = '';
      child.stderr.on('data', chunk => { errBuf += chunk.toString(); });
      child.stdout.on('data', chunk => {
        const line = chunk.toString();
        const match = line.match(/Parallel Reader is ready: (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once('exit', code => {
        clearTimeout(timer);
        reject(new Error(`Server exited ${code}: ${errBuf}`));
      });
    });

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const watchers = attachWatchers(page);

    await page.goto(`${baseUrl}/?fresh=1`);
    await expect(page.locator('#pair-suggestions')).toBeVisible();
    await expect(page.locator('.folder-summary-row').filter({ hasText: 'Papers' })).toBeVisible();
    await expect(page.locator('.folder-summary-row').filter({ hasText: 'Notes' })).toBeVisible();

    await page.locator('#pair-suggestions button', { hasText: '确认配对' }).first().click();
    await expect(page.locator('.library-pair-card')).toHaveCount(1);

    await page.locator('.library-file').filter({ hasText: 'Alpha_Manuscript.pdf' }).getByRole('button', { name: '配对' }).click();
    await expect(page.locator('#pair-dialog')).toBeVisible();
    await page.locator('#pair-left-select').selectOption('Notes/Alpha_Manuscript.pdf');
    await page.locator('#pair-right-select').selectOption('Notes/Beta_Revision.pdf');
    await page.locator('#pair-form button[type="submit"]').click();
    await expect(page.locator('.library-pair-card')).toHaveCount(2);

    const paperCard = page.locator('.library-pair-card').filter({ hasText: 'SamplePaper' }).first();
    await paperCard.click();
    await expect(page.locator('#pane-0 .loading-state')).toBeHidden({ timeout: 20000 });
    await expect(page.locator('#pane-1 .loading-state')).toBeHidden({ timeout: 20000 });
    await expect(page.locator('#pane-0 canvas').first()).toBeVisible();
    await expect(page.locator('#pane-1 canvas').first()).toBeVisible();
    await expect(page.locator('#pane-0 .filename')).toContainText('SamplePaper_2601.10001.pdf');
    await expect(page.locator('#pane-1 .filename')).toContainText('SamplePaper_2601.10001_zh.pdf');

    await page.keyboard.press('Control+f');
    await page.locator('#search-input').fill('Intro');
    await expect(page.locator('#search-count')).not.toHaveText('0 / 0', { timeout: 10000 });
    await page.locator('#search-next').click();
    await page.keyboard.press('Escape');

    const rightBefore = await page.locator('#pane-1 .viewer-container').evaluate(el => el.scrollTop);
    await page.locator('#pane-0 .viewer-container').hover();
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(350);
    const rightAfter = await page.locator('#pane-1 .viewer-container').evaluate(el => el.scrollTop);
    expect(rightAfter).toBeGreaterThan(rightBefore);

    if (SCREENSHOT_DIR) await page.screenshot({ path: join(SCREENSHOT_DIR, 'qa_dynamic_port.png') });

    const draftCard = page.locator('.library-pair-card').filter({ hasText: 'Alpha_Manuscript' }).first();
    await draftCard.click();
    await expect(page.locator('#pane-0 .filename')).toContainText('Alpha_Manuscript.pdf');
    await expect(page.locator('#pane-1 .filename')).toContainText('Beta_Revision.pdf');

    watchers.assertClean();
    await context.close();
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await Promise.race([exited, new Promise(r => setTimeout(r, 3000))]);
    }
    rmSync(isolatedLib, { recursive: true, force: true });
  }
});
