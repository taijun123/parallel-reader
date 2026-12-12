import * as pdfjs from 'pdfjs-dist';
import { EventBus, PDFViewer, PDFLinkService } from 'pdfjs-dist/web/pdf_viewer.mjs';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import './style.css';
import './studio.css';
import { pagePosition, topForPosition, clamp } from './sync.js';
import { setupLibrary } from './library.js';
import { setupMarks } from './marks.js';
import { setupSearch } from './search.js';
import { setupOutline } from './outline.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const $ = (s, root = document) => root.querySelector(s);

const icons = {
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M3 8V5h7l2 3h9v12H3Z"/><path d="M3 10h18"/></svg>',
  outline: '<svg viewBox="0 0 24 24"><path d="M4 6h16M8 12h12M8 18h12M4 12h.01M4 18h.01"/></svg>',
};

let active = 0;
let altDown = false;
let offset = 0;
let toastTimer = 0;
let saveTimer = 0;
let saveGen = 0;
let navSeq = 0;
let navController = null;
const paneNavControllers = [null, null];
let suppressAutoSaveCount = 0;
let knownSessionEpoch = null;
let interactionMode = 'select'; // 'select' | 'hand'
let activePair = null;
const panes = [];
const activePanEnders = new Set();

function notify(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3000);
}

function updateStatus() {
  const count = panes.filter(p => p.doc).length;
  const swapBtn = $('#swap-panes');
  if (swapBtn) swapBtn.disabled = count === 0;
  $('#align').disabled = count !== 2;

  if (count === 2) {
    const syncText = ($('#sync-scroll').checked ? '滚动同步' : '独立滚动') + ' · ' + ($('#sync-zoom').checked ? '缩放同步' : '独立缩放');
    const pairLabel = activePair ? `${activePair.title || activePair.leftPath.split('/').at(-1).replace(/\.pdf$/i, '')} · ` : '';
    $('#status').textContent = pairLabel + syncText;
  } else if (count === 1) {
    $('#status').textContent = '已打开一份文档，可继续打开另一份对照';
  } else {
    $('#status').textContent = '打开原文和译文，开始对照阅读';
  }
}

function geometry(p) {
  const first = p.viewer.getPageView(0)?.div;
  const origin = first?.offsetTop ?? 0;
  return Array.from({ length: p.doc.numPages }, (_, i) => {
    const el = p.viewer.getPageView(i).div;
    return { top: el.offsetTop - origin, height: el.offsetHeight };
  });
}

function position(p) {
  if (!p.doc) return 0;
  if ($('#sync-mode').value === 'progress') {
    return p.container.scrollTop / Math.max(1, p.container.scrollHeight - p.container.clientHeight);
  }
  return pagePosition(geometry(p), p.container.scrollTop);
}

function captureAlignment() {
  offset = panes.every(p => p.doc) ? position(panes[1]) - position(panes[0]) : 0;
}

function setScroll(p, top, left = p.container.scrollLeft) {
  const c = p.container;
  c.scrollTop = clamp(top, 0, Math.max(0, c.scrollHeight - c.clientHeight));
  c.scrollLeft = clamp(left, 0, Math.max(0, c.scrollWidth - c.clientWidth));
  p.expected = { top: c.scrollTop, left: c.scrollLeft };
}

function syncFrom(source) {
  const target = panes[1 - source.id];
  if (!source.doc || !target.doc || !$('#sync-scroll').checked || altDown) return;
  const pos = position(source) + (source.id === 0 ? offset : -offset);
  const top = $('#sync-mode').value === 'progress'
    ? pos * (target.container.scrollHeight - target.container.clientHeight)
    : topForPosition(geometry(target), pos);
  const ratioX = source.container.scrollLeft / Math.max(1, source.container.scrollWidth - source.container.clientWidth);
  setScroll(target, top, ratioX * (target.container.scrollWidth - target.container.clientWidth));
}

function jumpToMark(p, mark) {
  const page = p.viewer.getPageView(mark.page - 1)?.div;
  if (!page) return;
  active = p.id;
  p.muteUntil = performance.now() + 300;
  p.viewer.scrollPageIntoView({ pageNumber: mark.page });
  if (mark.rects.length) {
    const box = page.getBoundingClientRect();
    const view = p.container.getBoundingClientRect();
    const rect = mark.rects[0];
    const pageTop = p.container.scrollTop + box.top - view.top;
    const top = pageTop + Math.max(-12, box.height * rect.y - Math.min(100, view.height * 0.25));
    const x = box.left + box.width * rect.x;
    const left = x < view.left || x >= view.right ? p.container.scrollLeft + x - view.left - 18 : p.container.scrollLeft;
    setScroll(p, top, left);
  } else {
    setScroll(p, p.container.scrollTop);
  }
  p.viewer.update();
  page.classList.remove('mark-flash');
  requestAnimationFrame(() => page.classList.add('mark-flash'));
  scheduleSaveState();
}

function fitScale(p) {
  const page = p.viewer.getPageView(p.viewer.currentPageNumber - 1);
  if (!page) return 1;
  return clamp((p.container.clientWidth - 36) / (page.viewport.width / page.scale), 0.25, 4);
}

function wheelZoomFactor(e) {
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 33;
  else if (e.deltaMode === 2) dy *= 300;
  if (!dy) return 1;
  // 鼠标滚轮大步进保持每格约 10% 对称倍率；触控板小 deltaY 捏合走连续平滑指数步进
  if (Math.abs(dy) >= 40) return Math.pow(1.1, clamp(-dy / 100, -2, 2));
  return Math.exp(clamp(-dy * 0.004, -0.18, 0.18));
}

function captureZoomAnchor(pane, viewX, viewY) {
  if (!pane.doc) return null;
  const cRect = pane.container.getBoundingClientRect();
  const vx = clamp(viewX, 0, pane.container.clientWidth);
  const vy = clamp(viewY, 0, pane.container.clientHeight);
  const clientX = cRect.left + vx;
  const clientY = cRect.top + vy;

  let bestIndex = -1;
  let bestRect = null;
  let bestDist = Infinity;
  for (let i = 0; i < pane.doc.numPages; i++) {
    const pRect = pane.viewer.getPageView(i)?.div?.getBoundingClientRect();
    if (!pRect || pRect.width <= 0 || pRect.height <= 0) continue;
    if (clientY >= pRect.top && clientY <= pRect.bottom) {
      bestIndex = i;
      bestRect = pRect;
      break;
    }
    const dist = clientY < pRect.top ? pRect.top - clientY : clientY - pRect.bottom;
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = i;
      bestRect = pRect;
    }
  }
  if (bestIndex < 0 || !bestRect) return null;
  return {
    pageIndex: bestIndex,
    relX: (clientX - bestRect.left) / bestRect.width,
    relY: (clientY - bestRect.top) / bestRect.height,
    viewX: vx,
    viewY: vy,
  };
}

function applyZoomAnchor(pane, anchor) {
  if (!pane.doc || !anchor) return;
  const pRect = pane.viewer.getPageView(anchor.pageIndex)?.div?.getBoundingClientRect();
  if (!pRect || pRect.width <= 0 || pRect.height <= 0) return;
  const cRect = pane.container.getBoundingClientRect();
  const currX = pRect.left + anchor.relX * pRect.width;
  const currY = pRect.top + anchor.relY * pRect.height;
  const wantX = cRect.left + anchor.viewX;
  const wantY = cRect.top + anchor.viewY;
  const nextLeft = pane.container.scrollLeft + (currX - wantX);
  const nextTop = pane.container.scrollTop + (currY - wantY);
  setScroll(pane, nextTop, nextLeft);
  pane.viewer.update();
}

function changeZoom(p, value, independent = false, pointerAnchor = null) {
  if (!p.doc) return;
  active = p.id;
  const syncEnabled = $('#sync-zoom').checked && !independent && !altDown;
  const targets = syncEnabled ? panes.filter(x => x.doc) : [p];

  if (value === 'page-width') {
    for (const t of targets) t.muteUntil = performance.now() + 250;
    for (const t of targets) {
      t.viewer.currentScaleValue = fitScale(t);
    }
  } else {
    const prevScale = p.viewer.currentScale || 1;
    const nextScale = clamp(value, 0.25, 4);
    const ratio = nextScale / prevScale;
    const nextByPane = new Map();
    let anyChanged = false;
    for (const t of targets) {
      const current = t.viewer.currentScale || prevScale;
      const targetNext = t === p ? nextScale : clamp(current * ratio, 0.25, 4);
      nextByPane.set(t, targetNext);
      if (Math.abs(targetNext - current) >= 1e-4) anyChanged = true;
    }
    if (pointerAnchor && !anyChanged) return;

    for (const t of targets) t.muteUntil = performance.now() + 250;

    const anchors = new Map();
    if (pointerAnchor) {
      for (const t of targets) {
        const current = t.viewer.currentScale || prevScale;
        if (Math.abs(nextByPane.get(t) - current) < 1e-4) continue;
        const vx = t === p ? pointerAnchor.viewX : pointerAnchor.normX * t.container.clientWidth;
        const vy = t === p ? pointerAnchor.viewY : pointerAnchor.normY * t.container.clientHeight;
        const anchor = captureZoomAnchor(t, vx, vy);
        if (anchor) anchors.set(t, anchor);
      }
    }

    p.viewer.currentScaleValue = nextByPane.get(p);
    for (const t of targets) {
      if (t !== p) {
        t.viewer.currentScale = nextByPane.get(t);
      }
    }
    for (const [t, anchor] of anchors) {
      applyZoomAnchor(t, anchor);
    }
  }

  requestAnimationFrame(() => requestAnimationFrame(() => {
    for (const t of targets) {
      t.viewer.update();
      t.expected = { top: t.container.scrollTop, left: t.container.scrollLeft };
    }
    scheduleSaveState();
  }));
}

let passwordQueue = Promise.resolve();
function requestPdfPassword(fileName, isIncorrect, isCancelled) {
  const task = passwordQueue.then(() => {
    if (isCancelled()) return null;
    return new Promise(resolve => {
      const dlg = $('#password-dialog');
      const form = $('#password-form');
      const input = $('#password-input');
      const desc = $('#password-dialog-desc');
      const err = $('#password-error');
      const cancelBtn = $('#password-cancel');
      const toggleVis = $('#password-toggle-vis');

      desc.textContent = `文档“${fileName}”受密码保护，请输入打开密码：`;
      err.textContent = isIncorrect ? '密码不正确，请重新输入。' : '';
      input.value = '';
      input.type = 'password';
      toggleVis.textContent = '显示';

      let settled = false;
      let cancelCheck = 0;

      const onCancel = e => {
        e.preventDefault();
        finish(null);
      };
      const finish = val => {
        if (settled) return;
        settled = true;
        clearInterval(cancelCheck);
        dlg.removeEventListener('cancel', onCancel);
        form.onsubmit = null;
        cancelBtn.onclick = null;
        toggleVis.onclick = null;
        input.value = '';
        input.type = 'password';
        toggleVis.textContent = '显示';
        if (dlg.open) dlg.close();
        resolve(val);
      };

      cancelCheck = setInterval(() => {
        if (isCancelled()) finish(null);
      }, 100);

      toggleVis.onclick = () => {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        toggleVis.textContent = show ? '隐藏' : '显示';
        input.focus();
      };
      form.onsubmit = e => {
        e.preventDefault();
        finish(isCancelled() ? null : input.value);
      };
      cancelBtn.onclick = () => finish(null);
      dlg.addEventListener('cancel', onCancel);

      dlg.showModal();
      input.focus();
    });
  });
  passwordQueue = task.catch(() => null);
  return task;
}

function waitForPagesInit(p, token) {
  return new Promise(resolve => {
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      p.bus.off('pagesinit', onInit);
      clearTimeout(timer);
      p.cancelInit = null;
      resolve(ok);
    };
    const onInit = () => finish(token === p.token);
    const timer = setTimeout(() => finish(false), 12000);
    p.cancelInit = () => finish(false);
    p.bus.on('pagesinit', onInit);
  });
}

function createPane(id, title) {
  const root = document.createElement('section');
  root.className = 'pane';
  root.id = `pane-${id}`;
  root.setAttribute('aria-label', title);
  root.innerHTML = `
    <div class="pane-heading">
      <div class="pane-title"><b>${title}</b></div>
      <span class="filename">尚未打开文件</span>
      <div class="pane-head-actions">
        <button type="button" class="icon-btn" data-pane-action="outline" aria-label="${title}目录" title="打开 PDF 后可查看目录" aria-pressed="false" disabled>${icons.outline}</button>
        <button type="button" class="open-button quiet" title="导入并打开${title} PDF" aria-label="打开${title} PDF">${icons.open}<span>打开 PDF</span></button>
        <span class="pane-close-sep" aria-hidden="true"></span>
        <button type="button" class="close-file icon-btn" title="关闭文档" aria-label="关闭${title}" hidden>×</button>
      </div>
    </div>
    <div class="pane-tools">
      <div class="page-controls">
        <button type="button" data-action="previous" aria-label="${title}上一页">‹</button>
        <input class="page-input" type="number" min="1" value="1" aria-label="${title}页码" />
        <span class="page-count">/ 0</span>
        <button type="button" data-action="next" aria-label="${title}下一页">›</button>
      </div>
      <div class="zoom-controls">
        <button type="button" data-action="minus" aria-label="缩小${title}">−</button>
        <input class="zoom-input" aria-label="${title}缩放百分比" value="100%" inputmode="decimal" />
        <button type="button" data-action="plus" aria-label="放大${title}">+</button>
        <span class="tool-divider"></span>
        <button type="button" data-action="fit" class="fit-button" title="适应当前栏宽度">适应宽度</button>
      </div>
    </div>
    <div class="reading-surface">
      <div class="viewer-container" tabindex="0" aria-label="${title} PDF 阅读区"><div class="pdfViewer"></div></div>
      <div class="empty-state">
        <div class="paper-icon">${icons.file}<span>${id === 0 ? 'Aa' : '译'}</span></div>
        <h2>${id === 0 ? '从原文开始' : '把译文放在这里'}</h2>
        <button type="button" class="primary choose-file">${icons.open}选择${title} PDF</button>
        <span class="drop-hint">或将电脑里的 PDF 拖入此区域</span>
      </div>
      <div class="loading-state" hidden><span class="spinner"></span><span>正在打开文档…</span></div>
      <div class="drop-overlay">松开以打开${title}</div>
    </div>
    <input class="file-input" type="file" accept="application/pdf,.pdf" hidden />
  `;
  $('#workspace').append(root);

  const container = $('.viewer-container', root);
  const bus = new EventBus();
  const linkService = new PDFLinkService({ eventBus: bus, externalLinkTarget: 2 });
  const viewer = new PDFViewer({
    container,
    viewer: $('.pdfViewer', root),
    eventBus: bus,
    linkService,
    textLayerMode: 1,
    annotationMode: 1,
    removePageBorders: true,
  });
  linkService.setViewer(viewer);

  const p = {
    id,
    title,
    root,
    container,
    bus,
    viewer,
    linkService,
    doc: null,
    task: null,
    token: 0,
    expected: null,
    muteUntil: 0,
    sourceFile: null,
    markDoc: null,
    cancelInit: null,
  };
  panes.push(p);

  const readyControls = enabled => root.querySelectorAll('.pane-tools button, .pane-tools input').forEach(el => { el.disabled = !enabled; });
  readyControls(false);
  p.readyControls = readyControls;

  const picker = $('.file-input', root);
  for (const el of root.querySelectorAll('.open-button, .choose-file')) {
    el.onclick = () => picker.click();
  }
  picker.onchange = () => {
    const file = picker.files[0];
    picker.value = '';
    if (file) library.importFiles([file], p.id, library.getCurrentFolder());
  };

  $('.close-file', root).onclick = () => {
    beginNavigation();
    library.cancelOpen(id);
    closeFile(p);
    scheduleSaveState();
  };

  root.querySelector('[data-pane-action="outline"]').onclick = () => {
    outlineCtrl.toggleOutline(p);
  };

  root.addEventListener('pointerdown', () => { active = id; });

  // 抓手拖拽平移（使用 rAF 合并高频 syncFrom，模式切换时可立即强制中断）
  let panState = null;
  let panSyncFrame = 0;
  const endPan = e => {
    if (!panState) return;
    if (e && e.pointerId !== undefined && panState.pointerId !== e.pointerId) return;
    try {
      if (container.hasPointerCapture?.(panState.pointerId)) container.releasePointerCapture(panState.pointerId);
    } catch {}
    panState = null;
    cancelAnimationFrame(panSyncFrame);
    panSyncFrame = 0;
    container.classList.remove('panning');
    syncFrom(p);
    scheduleSaveState();
  };
  activePanEnders.add(() => endPan());

  container.addEventListener('pointerdown', e => {
    if (interactionMode !== 'hand' || e.button !== 0 || e.target.closest('a,button,input')) return;
    e.preventDefault();
    active = id;
    p.expected = null;
    p.muteUntil = 0;
    panState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: container.scrollLeft,
      startTop: container.scrollTop,
    };
    container.classList.add('panning');
    container.setPointerCapture(e.pointerId);
  });
  container.addEventListener('pointermove', e => {
    if (!panState || panState.pointerId !== e.pointerId) return;
    if (interactionMode !== 'hand') { endPan(); return; }
    const dx = e.clientX - panState.startX;
    const dy = e.clientY - panState.startY;
    container.scrollLeft = panState.startLeft - dx;
    container.scrollTop = panState.startTop - dy;
    if (!panSyncFrame) {
      panSyncFrame = requestAnimationFrame(() => {
        panSyncFrame = 0;
        syncFrom(p);
      });
    }
  });
  container.addEventListener('pointerup', endPan);
  container.addEventListener('pointercancel', endPan);
  container.addEventListener('lostpointercapture', endPan);

  container.addEventListener('wheel', e => {
    active = id;
    p.expected = null;
    p.muteUntil = 0;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = wheelZoomFactor(e);
      if (factor === 1) return;
      const cRect = container.getBoundingClientRect();
      const viewX = clamp(e.clientX - cRect.left, 0, container.clientWidth);
      const viewY = clamp(e.clientY - cRect.top, 0, container.clientHeight);
      const normX = container.clientWidth > 0 ? viewX / container.clientWidth : 0.5;
      const normY = container.clientHeight > 0 ? viewY / container.clientHeight : 0.5;
      changeZoom(p, clamp(viewer.currentScale * factor, 0.25, 4), e.altKey, { viewX, viewY, normX, normY });
    }
  }, { passive: false });

  container.addEventListener('pointerdown', () => { p.expected = null; p.muteUntil = 0; });
  container.addEventListener('keydown', () => { active = id; p.expected = null; });
  container.addEventListener('scroll', () => {
    if (!p.doc || performance.now() < p.muteUntil) return;
    if (p.expected && Math.abs(container.scrollTop - p.expected.top) < 2 && Math.abs(container.scrollLeft - p.expected.left) < 2) return;
    p.expected = null;
    if (active === id) syncFrom(p);
    scheduleSaveState();
  }, { passive: true });

  bus.on('pagechanging', ({ pageNumber }) => {
    $('.page-input', root).value = pageNumber;
    scheduleSaveState();
  });
  bus.on('scalechanging', ({ scale }) => {
    $('.zoom-input', root).value = `${Math.round(scale * 100)}%`;
  });
  bus.on('pagerendered', ({ error }) => {
    if (error) notify(`${title}中有页面未能渲染，请尝试重新打开文件`);
  });

  const go = page => {
    if (!p.doc) return;
    active = id;
    p.expected = null;
    viewer.currentPageNumber = clamp(page, 1, p.doc.numPages);
    requestAnimationFrame(() => {
      syncFrom(p);
      scheduleSaveState();
    });
  };
  p.goToPage = go;

  $('.page-input', root).onchange = e => {
    go(Number.parseInt(e.target.value, 10) || 1);
    e.target.value = viewer.currentPageNumber;
  };
  $('.zoom-input', root).onchange = e => {
    const n = parseFloat(e.target.value);
    if (Number.isFinite(n)) changeZoom(p, clamp(n / 100, 0.25, 4), e.altKey);
    e.target.value = `${Math.round(viewer.currentScale * 100)}%`;
  };
  root.querySelectorAll('[data-action]').forEach(button => {
    button.onclick = e => {
      const action = button.dataset.action;
      if (action === 'previous' || action === 'next') go(viewer.currentPageNumber + (action === 'next' ? 1 : -1));
      else changeZoom(p, action === 'fit' ? 'page-width' : clamp(viewer.currentScale + (action === 'plus' ? 0.1 : -0.1), 0.25, 4), e.altKey);
    };
  });

  let dragDepth = 0;
  root.addEventListener('dragenter', e => {
    if (!e.dataTransfer?.types?.includes('Files') || e.dataTransfer.types.includes('application/x-parallel-reader-path')) return;
    e.preventDefault();
    dragDepth++;
    root.classList.add('dragging');
  });
  root.addEventListener('dragover', e => {
    if (!e.dataTransfer?.types?.includes('Files') || e.dataTransfer.types.includes('application/x-parallel-reader-path')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  root.addEventListener('dragleave', () => {
    if (dragDepth > 0 && --dragDepth <= 0) root.classList.remove('dragging');
  });
  root.addEventListener('drop', e => {
    if (!e.dataTransfer?.files?.length || e.dataTransfer.types.includes('application/x-parallel-reader-path')) return;
    e.preventDefault();
    dragDepth = 0;
    root.classList.remove('dragging');
    const file = e.dataTransfer.files[0];
    if (file) library.importFiles([file], p.id, library.getCurrentFolder());
  });

  return p;
}

async function closeFile(p) {
  p.token++;
  p.cancelInit?.();
  const prevDocId = p.markDoc?.id;
  const old = p.task;
  p.task = null;
  p.doc = null;
  p.markDoc = null;
  p.sourceFile = null;
  p.viewer.setDocument(null);
  p.linkService.setDocument(null);
  p.readyControls(false);
  $('.empty-state', p.root).hidden = false;
  $('.loading-state', p.root).hidden = true;
  $('.close-file', p.root).hidden = true;
  $('.filename', p.root).textContent = '尚未打开文件';
  $('.filename', p.root).title = '';
  $('.page-count', p.root).textContent = '/ 0';
  $('.page-input', p.root).value = 1;
  offset = 0;
  updateStatus();
  outlineCtrl.loadOutline(p);
  marking.documentChanged(p);
  searchCtrl.clearDoc(prevDocId);
  searchCtrl.refresh();
  if (old) await old.destroy().catch(() => {});
}

async function loadFile(p, file, options = {}) {
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    notify('请选择 PDF 格式的文件');
    return false;
  }
  const closing = closeFile(p);
  const token = p.token;
  await closing;
  if (token !== p.token) return false;

  $('.empty-state', p.root).hidden = true;
  $('.loading-state', p.root).hidden = false;
  $('.filename', p.root).textContent = file.name;
  $('.filename', p.root).title = file.libraryPath || file.name;
  $('.close-file', p.root).hidden = false;

  try {
    const data = new Uint8Array(await file.arrayBuffer());
    const hash = await crypto.subtle.digest('SHA-256', data);
    const docId = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
    if (token !== p.token || options.isStale?.()) {
      if (token === p.token) await closeFile(p);
      return false;
    }

    const task = pdfjs.getDocument({
      data,
      cMapUrl: '/pdf-assets/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdf-assets/standard_fonts/',
      wasmUrl: '/pdf-assets/wasm/',
      isEvalSupported: false,
    });
    p.task = task;
    task.onPassword = async (updatePassword, reason) => {
      const isCancelled = () => token !== p.token || Boolean(options.isStale?.());
      const password = await requestPdfPassword(
        file.name,
        reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD,
        isCancelled,
      );
      if (isCancelled()) {
        task.destroy().catch(() => {});
        if (token === p.token) closeFile(p);
        return;
      }
      if (password === null) closeFile(p);
      else updatePassword(password);
    };

    const doc = await task.promise;
    if (token !== p.token || options.isStale?.()) {
      await task.destroy();
      if (token === p.token) await closeFile(p);
      return false;
    }

    p.doc = doc;
    p.sourceFile = file;
    p.muteUntil = performance.now() + 450;
    const initWait = waitForPagesInit(p, token);
    p.viewer.setDocument(doc);
    p.linkService.setDocument(doc);
    const ok = await initWait;
    if (!ok || token !== p.token || options.isStale?.()) {
      if (token === p.token) await closeFile(p);
      return false;
    }

    const other = panes[1 - p.id];
    if (typeof options.scale === 'number' && options.scale >= 0.25 && options.scale <= 4) {
      p.viewer.currentScaleValue = options.scale;
    } else if ($('#sync-zoom').checked && other.doc && !options.skipAutoZoomMatch) {
      p.viewer.currentScaleValue = other.viewer.currentScale;
    } else {
      p.viewer.currentScaleValue = fitScale(p);
    }

    $('.page-count', p.root).textContent = `/ ${doc.numPages}`;
    $('.page-input', p.root).max = doc.numPages;
    $('.loading-state', p.root).hidden = true;
    p.readyControls(true);
    p.markDoc = {
      id: docId,
      name: file.name,
      path: file.libraryPath,
      getBytes: async () => new Uint8Array(await file.arrayBuffer()),
    };

    marking.documentChanged(p);
    outlineCtrl.loadOutline(p);
    updateStatus();
    searchCtrl.refresh();

    requestAnimationFrame(() => {
      if (token !== p.token) return;
      p.viewer.update();
      if (suppressAutoSaveCount === 0) captureAlignment();
      scheduleSaveState();
    });
    return true;
  } catch (error) {
    if (token !== p.token) return false;
    await closeFile(p);
    notify(error.name === 'InvalidPDFException' ? '文件无法解析，请检查 PDF 是否完整' : '打开失败，请检查文件或重新选择');
    return false;
  }
}

async function applyPaneState(p, { page, scrollTop }) {
  if (!p.doc) return;
  p.muteUntil = performance.now() + 450;
  if (typeof scrollTop === 'number' && Number.isFinite(scrollTop) && scrollTop >= 0) {
    setScroll(p, scrollTop);
  } else if (Number.isSafeInteger(page) && page >= 1) {
    p.viewer.currentPageNumber = clamp(page, 1, p.doc.numPages);
    setScroll(p, p.container.scrollTop);
  }
  p.viewer.update();
  $('.page-input', p.root).value = p.viewer.currentPageNumber;
}

function invalidatePendingSaves() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  saveGen++;
}

function beginNavigation(targetPane = null) {
  if (suppressAutoSaveCount === 0 && panes.some(p => p.doc)) {
    flushSaveState();
  }
  invalidatePendingSaves();
  navSeq++;
  navController?.abort();
  navController = new AbortController();
    if (targetPane === null) {
    for (const i of [0, 1]) {
      paneNavControllers[i]?.abort();
      paneNavControllers[i] = null;
    }
  } else {
    paneNavControllers[targetPane]?.abort();
    paneNavControllers[targetPane] = new AbortController();
    panes[1 - targetPane]?.cancelInit?.();
    return { seq: navSeq, signal: paneNavControllers[targetPane].signal };
  }
  return { seq: navSeq, signal: navController.signal };
}

async function restorePairOrFiles({ leftPath, rightPath, state = {} }) {
  const { seq, signal } = beginNavigation();
  suppressAutoSaveCount++;
  try {
    if (typeof state.syncScroll === 'boolean') $('#sync-scroll').checked = state.syncScroll;
    if (typeof state.syncZoom === 'boolean') $('#sync-zoom').checked = state.syncZoom;
    if (state.syncMode === 'page' || state.syncMode === 'progress') $('#sync-mode').value = state.syncMode;

    const files = await Promise.all([
      leftPath ? library.fetchLibraryFile(leftPath, signal).catch(() => null) : null,
      rightPath ? library.fetchLibraryFile(rightPath, signal).catch(() => null) : null,
    ]);
    if (seq !== navSeq) return;

    const isStale = () => seq !== navSeq;
    await Promise.all([
      files[0] ? loadFile(panes[0], files[0], { scale: state.leftScale, skipAutoZoomMatch: true, isStale }) : closeFile(panes[0]),
      files[1] ? loadFile(panes[1], files[1], { scale: state.rightScale, skipAutoZoomMatch: true, isStale }) : closeFile(panes[1]),
    ]);
    if (seq !== navSeq) return;

    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (seq !== navSeq) return;

    await applyPaneState(panes[0], { page: state.leftPage, scrollTop: state.leftScrollTop });
    await applyPaneState(panes[1], { page: state.rightPage, scrollTop: state.rightScrollTop });

    if (typeof state.offset === 'number' && Number.isFinite(state.offset)) {
      offset = state.offset;
    } else {
      captureAlignment();
    }
    updateStatus();
  } finally {
    suppressAutoSaveCount = Math.max(0, suppressAutoSaveCount - 1);
    if (seq === navSeq) scheduleSaveState();
  }
}

async function swapPanesView(fromPairCard = false) {
  if (!panes.some(p => p.doc)) return;
  const { seq } = beginNavigation();
  suppressAutoSaveCount++;
  try {
    const snap = panes.map(p => ({
      file: p.sourceFile,
      scale: p.doc ? p.viewer.currentScale : undefined,
      page: p.doc ? p.viewer.currentPageNumber : undefined,
      scrollTop: p.doc ? p.container.scrollTop : undefined,
    }));
    const nextOffset = panes.every(p => p.doc) ? -offset : 0;

    if (!fromPairCard && activePair && panes[0].markDoc?.path === activePair.leftPath && panes[1].markDoc?.path === activePair.rightPath) {
      const swapRes = await fetch('/api/pairs', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: activePair.id, swap: true }),
      }).then(r => (r.ok ? r.json() : null)).catch(() => null);
      if (typeof swapRes?.sessionEpoch === 'number') knownSessionEpoch = swapRes.sessionEpoch;
      await library.refresh();
      if (seq !== navSeq) return;
    }

    const isStale = () => seq !== navSeq;
    await Promise.all([
      snap[1].file ? loadFile(panes[0], snap[1].file, { scale: snap[1].scale, skipAutoZoomMatch: true, isStale }) : closeFile(panes[0]),
      snap[0].file ? loadFile(panes[1], snap[0].file, { scale: snap[0].scale, skipAutoZoomMatch: true, isStale }) : closeFile(panes[1]),
    ]);
    if (seq !== navSeq) return;

    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (seq !== navSeq) return;

    await applyPaneState(panes[0], { page: snap[1].page, scrollTop: snap[1].scrollTop });
    await applyPaneState(panes[1], { page: snap[0].page, scrollTop: snap[0].scrollTop });
    offset = nextOffset;
    updateStatus();
    if (!fromPairCard) notify('已互换左右两栏文档');
  } finally {
    suppressAutoSaveCount = Math.max(0, suppressAutoSaveCount - 1);
    if (seq === navSeq) scheduleSaveState();
  }
}

function captureStateSnapshot() {
  return {
    leftPage: panes[0].doc ? panes[0].viewer.currentPageNumber : undefined,
    rightPage: panes[1].doc ? panes[1].viewer.currentPageNumber : undefined,
    leftScrollTop: panes[0].doc ? panes[0].container.scrollTop : undefined,
    rightScrollTop: panes[1].doc ? panes[1].container.scrollTop : undefined,
    leftScale: panes[0].doc ? panes[0].viewer.currentScale : undefined,
    rightScale: panes[1].doc ? panes[1].viewer.currentScale : undefined,
    offset,
    syncScroll: $('#sync-scroll').checked,
    syncZoom: $('#sync-zoom').checked,
    syncMode: $('#sync-mode').value,
  };
}

function buildSessionPayload() {
  const state = captureStateSnapshot();
  const pairId = library.getActivePairId();
  const leftPath = panes[0].markDoc?.path || null;
  const rightPath = panes[1].markDoc?.path || null;
  return {
    expectedEpoch: knownSessionEpoch,
    session: {
      pairId,
      leftPath,
      rightPath,
      activePane: active,
      interactionMode,
      state,
    },
    pairState: pairId ? { id: pairId, leftPath, rightPath, state } : undefined,
  };
}

function flushSaveState(useBeacon = false) {
  if (suppressAutoSaveCount > 0) return;
  const payload = buildSessionPayload();
  if (payload.pairState) {
    library.syncLocalPairState(payload.pairState.id, payload.pairState.state);
  }
  const body = JSON.stringify(payload);
  if (useBeacon && navigator.sendBeacon) {
    navigator.sendBeacon('/api/session', new Blob([body], { type: 'application/json' }));
    return;
  }
  fetch('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).then(r => (r.ok ? r.json() : null)).then(res => {
    if (typeof res?.sessionEpoch === 'number') knownSessionEpoch = res.sessionEpoch;
  }).catch(() => {});
}

function scheduleSaveState() {
  if (suppressAutoSaveCount > 0) return;
  clearTimeout(saveTimer);
  const myGen = ++saveGen;
  saveTimer = setTimeout(() => {
    saveTimer = 0;
    if (myGen !== saveGen || suppressAutoSaveCount > 0) return;
    flushSaveState(false);
  }, 450);
}

window.addEventListener('pagehide', () => {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = 0;
    flushSaveState(true);
  }
});

const themeColors = { light: '#f3f5f4', warm: '#ede6d8', dark: '#11161f' };
function applyTheme(theme, pdfDarkFilter, persist = false) {
  const valid = ['light', 'warm', 'dark'].includes(theme) ? theme : 'light';
  document.documentElement.dataset.theme = valid;
  document.documentElement.dataset.pdfDarkFilter = String(Boolean(pdfDarkFilter));
  const meta = $('meta[name="theme-color"]');
  if (meta) meta.content = themeColors[valid];

  document.querySelectorAll('.theme-option').forEach(btn => {
    btn.setAttribute('aria-checked', String(btn.dataset.themeChoice === valid));
  });
  const filterRow = $('#pdf-dark-filter-row');
  const filterBox = $('#pdf-dark-filter');
  if (filterRow) filterRow.hidden = valid !== 'dark';
  if (filterBox) filterBox.checked = Boolean(pdfDarkFilter);

  if (persist) {
    fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferences: { theme: valid, pdfDarkFilter: Boolean(pdfDarkFilter) } }),
    }).catch(() => {});
  }
}

const themeToggle = $('#theme-toggle');
const themePopover = $('#theme-popover');
themeToggle.onclick = e => {
  e.stopPropagation();
  const nextHidden = !themePopover.hidden;
  themePopover.hidden = nextHidden;
  themeToggle.setAttribute('aria-expanded', String(!nextHidden));
};
document.addEventListener('pointerdown', e => {
  if (!themePopover.hidden && !themePopover.contains(e.target) && e.target !== themeToggle && !themeToggle.contains(e.target)) {
    themePopover.hidden = true;
    themeToggle.setAttribute('aria-expanded', 'false');
  }
});
document.querySelectorAll('.theme-option').forEach(btn => {
  btn.onclick = () => {
    applyTheme(btn.dataset.themeChoice, $('#pdf-dark-filter').checked, true);
  };
});
$('#pdf-dark-filter').onchange = e => {
  applyTheme(document.documentElement.dataset.theme || 'light', e.target.checked, true);
};

function setInteractionMode(mode) {
  interactionMode = mode === 'hand' ? 'hand' : 'select';
  if (interactionMode !== 'hand') {
    for (const endPan of activePanEnders) endPan();
  }
  $('#tool-select').setAttribute('aria-pressed', String(interactionMode === 'select'));
  $('#tool-hand').setAttribute('aria-pressed', String(interactionMode === 'hand'));
  document.body.classList.toggle('hand-mode', interactionMode === 'hand');
  marking?.setHandMode(interactionMode === 'hand');
}
$('#tool-select').onclick = () => { setInteractionMode('select'); scheduleSaveState(); };
$('#tool-hand').onclick = () => { setInteractionMode('hand'); scheduleSaveState(); };

createPane(0, '原文');
createPane(1, '译文');

const outlineCtrl = setupOutline({
  panes,
  onAfterNavigate: (pane, prevScale) => {
    if ($('#sync-zoom').checked && prevScale && Math.abs(pane.viewer.currentScale - prevScale) > 0.005) {
      const other = panes[1 - pane.id];
      if (other.doc) {
        const ratio = pane.viewer.currentScale / prevScale;
        other.muteUntil = performance.now() + 250;
        other.viewer.currentScale = clamp(other.viewer.currentScale * ratio, 0.25, 4);
      }
    }
    scheduleSaveState();
  },
});
const searchCtrl = setupSearch({ panes, getActivePane: () => panes[active], setScroll });
const marking = setupMarks({
  panes,
  notify,
  jump: jumpToMark,
  isHandMode: () => interactionMode === 'hand',
  onExitHandMode: () => setInteractionMode('select'),
});

const library = setupLibrary({
  load: (id, file) => loadFile(panes[id], file),
  onBeforeSingleOpen: paneId => beginNavigation(paneId).signal,
  onOpenPair: pair => restorePairOrFiles({ leftPath: pair.leftPath, rightPath: pair.rightPath, state: pair.state }),
  onPairSwapped: updated => {
    if (typeof updated?.sessionEpoch === 'number') knownSessionEpoch = updated.sessionEpoch;
    return swapPanesView(true);
  },
  onActivePairChange: pair => {
    activePair = pair;
    updateStatus();
  },
  onSessionEpochChange: epoch => {
    knownSessionEpoch = epoch;
  },
  onSidebarToggle: visible => {
    fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferences: { sidebarOpen: Boolean(visible) } }),
    }).catch(() => {});
  },
  getActivePaneId: () => active,
  getOpenPaths: () => panes.map(p => p.markDoc?.path || null),
  onPathsMutated: changes => {
    for (const change of changes) {
      for (const pane of panes) {
        const cur = pane.markDoc?.path;
        if (!cur) continue;
        if (change.deletedPath) {
          const hit = change.isDir ? cur.startsWith(`${change.deletedPath}/`) : cur === change.deletedPath;
          if (hit) closeFile(pane);
        } else if (change.oldPath && change.newPath) {
          let next = null;
          if (change.isDir && cur.startsWith(`${change.oldPath}/`)) {
            next = change.newPath + cur.slice(change.oldPath.length);
          } else if (!change.isDir && cur === change.oldPath) {
            next = change.newPath;
          }
          if (next) {
            const nextName = next.split('/').at(-1);
            pane.markDoc.path = next;
            pane.markDoc.name = nextName;
            if (pane.sourceFile) {
              const updated = new File([pane.sourceFile], nextName, { type: 'application/pdf' });
              updated.libraryPath = next;
              pane.sourceFile = updated;
            }
            $('.filename', pane.root).textContent = nextName;
            $('.filename', pane.root).title = next;
            window.dispatchEvent(new CustomEvent('reader-marks-change'));
          }
        }
      }
    }
    scheduleSaveState();
  },
  notify,
});

$('#sync-scroll').onchange = () => {
  captureAlignment();
  updateStatus();
  scheduleSaveState();
};
$('#sync-zoom').onchange = () => {
  updateStatus();
  scheduleSaveState();
};
$('#sync-mode').onchange = () => {
  captureAlignment();
  notify('已按当前位置切换同步方式');
  scheduleSaveState();
};
$('#align').onclick = () => {
  captureAlignment();
  notify('已将左右当前位置设为同步起点');
  scheduleSaveState();
};
$('#swap-panes').onclick = () => swapPanesView(false);

let readingLayoutToken = 0;
function setReadingMode(enabled) {
  const token = ++readingLayoutToken;
  const positions = panes.map(p => ({ top: p.container.scrollTop, left: p.container.scrollLeft }));
  for (const p of panes) p.muteUntil = performance.now() + 250;
  document.body.classList.toggle('reading-mode', enabled);
  $('#reading-mode').setAttribute('aria-pressed', String(enabled));
  $('#exit-reading-mode').hidden = !enabled;
  (enabled ? $('#exit-reading-mode') : $('#reading-mode')).focus({ preventScroll: true });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (token !== readingLayoutToken) return;
    for (const p of panes) {
      if (!p.doc) continue;
      setScroll(p, positions[p.id].top, positions[p.id].left);
      p.viewer.update();
    }
    captureAlignment();
  }));
}
$('#reading-mode').onclick = () => setReadingMode(true);
$('#exit-reading-mode').onclick = () => setReadingMode(false);

document.addEventListener('keydown', e => {
  altDown = e.altKey;
  if (e.defaultPrevented) return;

  const hasOpenDialog = Boolean(document.querySelector('dialog[open]'));
  if (hasOpenDialog) return; // 模态弹窗打开时，完全交由弹窗处理

  const inInput = Boolean(e.target.closest?.('input,textarea,select,[contenteditable]'));
  const mod = e.ctrlKey || e.metaKey;

  if (mod && !e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (e.shiftKey) setReadingMode(!document.body.classList.contains('reading-mode'));
    else searchCtrl.open();
    return;
  }

  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    library.setSidebarVisible(!library.isSidebarVisible(), true);
    return;
  }

  if (e.key === 'F11') {
    e.preventDefault();
    setReadingMode(!document.body.classList.contains('reading-mode'));
    return;
  }

  if (mod && !inInput) {
    const target = panes[active]?.doc ? panes[active] : panes.find(p => p.doc);
    if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd') {
      e.preventDefault();
      if (target) changeZoom(target, clamp((target.viewer.currentScale || 1) + 0.1, 0.25, 4), e.altKey);
      return;
    }
    if (e.key === '-' || e.code === 'NumpadSubtract') {
      e.preventDefault();
      if (target) changeZoom(target, clamp((target.viewer.currentScale || 1) - 0.1, 0.25, 4), e.altKey);
      return;
    }
    if (e.key === '0' || e.code === 'Numpad0') {
      e.preventDefault();
      if (target) changeZoom(target, 'page-width', e.altKey);
      return;
    }
  }

  if (e.key === 'Escape') {
    if (!themePopover.hidden) {
      themePopover.hidden = true;
      themeToggle.setAttribute('aria-expanded', 'false');
      e.preventDefault();
      return;
    }
    if (searchCtrl.close()) { e.preventDefault(); return; }
    if (outlineCtrl.closeAll()) { e.preventDefault(); return; }
    if (marking.clearTransientMode()) { e.preventDefault(); return; }
    if (document.body.classList.contains('reading-mode')) {
      e.preventDefault();
      setReadingMode(false);
    }
    return;
  }

  if (inInput || mod || e.altKey) return;

  const keyLower = e.key.toLowerCase();
  if (keyLower === 'h') {
    e.preventDefault();
    setInteractionMode(interactionMode === 'hand' ? 'select' : 'hand');
    scheduleSaveState();
    return;
  }
  if (keyLower === 'v') {
    e.preventDefault();
    setInteractionMode('select');
    scheduleSaveState();
    return;
  }
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
    const target = panes[active]?.doc ? panes[active] : panes.find(p => p.doc);
    if (target) {
      e.preventDefault();
      target.goToPage(target.viewer.currentPageNumber - 1);
    }
    return;
  }
  if (e.key === 'ArrowRight' || e.key === 'PageDown') {
    const target = panes[active]?.doc ? panes[active] : panes.find(p => p.doc);
    if (target) {
      e.preventDefault();
      target.goToPage(target.viewer.currentPageNumber + 1);
    }
  }
});

document.addEventListener('keyup', e => { altDown = e.altKey; });
window.addEventListener('blur', () => { altDown = false; });

$('#help').onclick = () => $('#help-dialog').showModal();
$('#help-done').onclick = () => $('#help-dialog').close();

document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => e.preventDefault());

async function bootstrapSession() {
  const startSeq = navSeq;
  try {
    await library.ready;
    const res = await fetch('/api/session', { cache: 'no-store' });
    if (!res.ok || startSeq !== navSeq) return;
    const data = await res.json();
    if (startSeq !== navSeq) return;
    if (typeof data.sessionEpoch === 'number') knownSessionEpoch = data.sessionEpoch;

    const prefs = data.preferences || {};
    applyTheme(prefs.theme || 'light', Boolean(prefs.pdfDarkFilter), false);
    if (typeof prefs.sidebarOpen === 'boolean' && !matchMedia('(max-width:700px)').matches) {
      library.setSidebarVisible(prefs.sidebarOpen, false);
    }

    const params = new URLSearchParams(location.search);
    if (params.get('fresh') === '1') return;

    const session = data.session || {};
    if (session.interactionMode) setInteractionMode(session.interactionMode);
    if (typeof session.activePane === 'number') active = session.activePane;

    let leftPath = session.leftPath || null;
    let rightPath = session.rightPath || null;
    let state = session.state || {};
    if (session.pairId) {
      const pair = library.getPairs().find(p => p.id === session.pairId);
      if (pair) {
        leftPath = pair.leftPath;
        rightPath = pair.rightPath;
        state = { ...pair.state, ...state };
      }
    }
    if ((leftPath || rightPath) && startSeq === navSeq && !panes.some(p => p.doc || p.task)) {
      await restorePairOrFiles({ leftPath, rightPath, state });
    }
  } catch {
    // 会话恢复失败不影响正常使用
  }
}

updateStatus();
bootstrapSession();
