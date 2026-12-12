import * as pdfjs from 'pdfjs-dist';

const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
const MAX_RESULTS = 500;
const MAX_CACHE_DOCS = 12;

export function setupSearch({ panes, getActivePane, setScroll }) {
  const bar = document.querySelector('#search-bar');
  const input = document.querySelector('#search-input');
  const scopeSelect = document.querySelector('#search-scope');
  const countEl = document.querySelector('#search-count');
  const prevBtn = document.querySelector('#search-prev');
  const nextBtn = document.querySelector('#search-next');
  const closeBtn = document.querySelector('#search-close');
  const openBtn = document.querySelector('#open-search');

  const textCache = new Map(); // docId -> Map<pageNumber, { text, lower, spans }>
  let matches = [];
  let currentIndex = -1;
  let truncated = false;
  let searchTimer = 0;
  let searchToken = 0;

  function touchCache(docId) {
    if (!textCache.has(docId)) {
      if (textCache.size >= MAX_CACHE_DOCS) {
        const oldestKey = textCache.keys().next().value;
        if (oldestKey) textCache.delete(oldestKey);
      }
      textCache.set(docId, new Map());
    }
    return textCache.get(docId);
  }

  function clearDoc(docId) {
    if (!docId) return;
    const stillUsed = panes.some(p => p.markDoc?.id === docId);
    if (!stillUsed) textCache.delete(docId);
  }

  async function extractPageIndex(pane, pageNumber) {
    const docId = pane.markDoc?.id;
    const expectedDoc = pane.doc;
    if (!docId || !expectedDoc) return null;
    const docMap = touchCache(docId);
    if (docMap.has(pageNumber)) return docMap.get(pageNumber);

    try {
      const page = await expectedDoc.getPage(pageNumber);
      if (pane.doc !== expectedDoc) return null;
      const vp = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      if (pane.doc !== expectedDoc) return null;

      let text = '';
      const spans = [];
      for (const item of content.items) {
        const str = item.str || '';
        if (!str) continue;
        const start = text.length;
        text += str;
        const end = text.length;
        const t = pdfjs.Util.transform(vp.transform, item.transform);
        const itemH = Math.max(4, item.height || Math.hypot(t[2], t[3]) || 12);
        const itemW = Math.max(0, item.width || 0);
        spans.push({
          start,
          end,
          len: str.length,
          x: t[4],
          y: t[5] - itemH * 0.88,
          w: itemW,
          h: itemH * 1.08,
          vpW: vp.width,
          vpH: vp.height,
        });
        if (item.hasEOL) text += '\n';
      }

      const entry = { text, lower: text.toLowerCase(), spans };
      docMap.set(pageNumber, entry);
      return entry;
    } catch {
      return null;
    }
  }

  function estimateRects(entry, matchStart, matchEnd) {
    const rects = [];
    for (const span of entry.spans) {
      if (span.end <= matchStart || span.start >= matchEnd || span.len <= 0 || span.w <= 0) continue;
      const s = Math.max(0, matchStart - span.start) / span.len;
      const e = Math.min(span.len, matchEnd - span.start) / span.len;
      const rx = clamp((span.x + span.w * s) / span.vpW, 0, 1);
      const ry = clamp(span.y / span.vpH, 0, 1);
      const rw = clamp((span.w * (e - s)) / span.vpW, 0.002, 1 - rx);
      const rh = clamp(span.h / span.vpH, 0.005, 1 - ry);
      rects.push({ x: rx, y: ry, w: rw, h: rh });
    }
    return rects;
  }

  // 页面已渲染文本层时，使用真实 DOM TextNode Range.getClientRects() 精算坐标，处理比例字体和任意旋转
  function measureRenderedPageMatches(pageEl, query) {
    const textLayer = pageEl.querySelector('.textLayer');
    if (!textLayer) return null;
    const bounds = pageEl.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;

    const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let raw = '';
    let node;
    while ((node = walker.nextNode())) {
      const val = node.nodeValue || '';
      if (!val) continue;
      nodes.push({ node, start: raw.length, end: raw.length + val.length });
      raw += val;
    }
    if (!raw) return null;

    const lower = raw.toLowerCase();
    const out = [];
    let pos = 0;
    const range = document.createRange();

    while ((pos = lower.indexOf(query, pos)) !== -1) {
      const endPos = pos + query.length;
      const rects = [];
      for (const seg of nodes) {
        if (seg.end <= pos || seg.start >= endPos) continue;
        range.setStart(seg.node, Math.max(0, pos - seg.start));
        range.setEnd(seg.node, Math.min(seg.end - seg.start, endPos - seg.start));
        for (const box of range.getClientRects()) {
          if (box.width < 0.5 || box.height < 0.5) continue;
          const x = clamp((box.left - bounds.left) / bounds.width, 0, 1);
          const y = clamp((box.top - bounds.top) / bounds.height, 0, 1);
          const w = clamp(box.width / bounds.width, 0.002, 1 - x);
          const h = clamp(box.height / bounds.height, 0.005, 1 - y);
          rects.push({ x, y, w, h });
        }
      }
      out.push(rects);
      pos += Math.max(1, query.length);
    }
    return out;
  }

  function paintPage(pane, pageEl) {
    pageEl.querySelector('.search-layer')?.remove();
    const pageNum = Number(pageEl.dataset.pageNumber);
    const pageMatches = matches
      .map((m, idx) => ({ ...m, idx }))
      .filter(m => m.pane.id === pane.id && m.page === pageNum);
    if (!pageMatches.length) return;

    const query = input.value.trim().toLowerCase();
    const preciseList = query ? measureRenderedPageMatches(pageEl, query) : null;

    const layer = document.createElement('div');
    layer.className = 'search-layer';
    layer.setAttribute('aria-hidden', 'true');
    pageMatches.forEach((m, ordinal) => {
      const rects = preciseList && preciseList[ordinal]?.length ? preciseList[ordinal] : m.rects;
      for (const rect of rects) {
        const hit = document.createElement('div');
        hit.className = m.idx === currentIndex ? 'search-hit current' : 'search-hit';
        hit.style.left = `${rect.x * 100}%`;
        hit.style.top = `${rect.y * 100}%`;
        hit.style.width = `${rect.w * 100}%`;
        hit.style.height = `${rect.h * 100}%`;
        layer.append(hit);
      }
    });
    pageEl.append(layer);
  }

  function paintAll() {
    for (const pane of panes) {
      for (const pageEl of pane.container.querySelectorAll('.page:has(.canvasWrapper), .page:has(.search-layer)')) {
        paintPage(pane, pageEl);
      }
    }
  }

  function updateCounter() {
    if (!input.value.trim()) {
      countEl.textContent = '0 / 0';
      countEl.title = '';
      prevBtn.disabled = nextBtn.disabled = true;
      return;
    }
    const suffix = truncated ? '+' : '';
    countEl.textContent = matches.length ? `${currentIndex + 1} / ${matches.length}${suffix}` : '0 / 0';
    countEl.title = truncated ? `仅展示前 ${MAX_RESULTS} 条匹配结果` : '';
    prevBtn.disabled = nextBtn.disabled = matches.length === 0;
  }

  function jumpToMatch(index) {
    if (!matches.length) return;
    currentIndex = (index + matches.length) % matches.length;
    const match = matches[currentIndex];
    const { pane, page, rects } = match;
    if (!pane.doc) return;
    pane.muteUntil = performance.now() + 350;
    pane.viewer.scrollPageIntoView({ pageNumber: page });
    const pageEl = pane.viewer.getPageView(page - 1)?.div;
    if (pageEl) {
      paintPage(pane, pageEl);
      const hitEl = pageEl.querySelector('.search-hit.current');
      const box = pageEl.getBoundingClientRect();
      const view = pane.container.getBoundingClientRect();
      if (hitEl) {
        const hBox = hitEl.getBoundingClientRect();
        const top = pane.container.scrollTop + hBox.top - view.top - view.height * 0.3;
        const left = hBox.left < view.left || hBox.right > view.right
          ? pane.container.scrollLeft + hBox.left - view.left - view.width * 0.25
          : pane.container.scrollLeft;
        setScroll(pane, top, left);
      } else if (rects.length) {
        const r = rects[0];
        const pageTop = pane.container.scrollTop + box.top - view.top;
        const top = pageTop + Math.max(-16, box.height * r.y - view.height * 0.3);
        const targetX = box.left + box.width * r.x;
        const left = targetX < view.left || targetX > view.right
          ? pane.container.scrollLeft + targetX - view.left - view.width * 0.25
          : pane.container.scrollLeft;
        setScroll(pane, top, left);
      }
    }
    pane.viewer.update();
    paintAll();
    updateCounter();
  }

  function targetPanes() {
    const val = scopeSelect.value;
    if (val === '0') return [panes[0]].filter(p => p.doc);
    if (val === '1') return [panes[1]].filter(p => p.doc);
    if (val === 'active') {
      const active = getActivePane();
      return active?.doc ? [active] : panes.filter(p => p.doc).slice(0, 1);
    }
    return panes.filter(p => p.doc);
  }

  async function runSearch(token, jumpFirst = true) {
    const query = input.value.trim().toLowerCase();
    matches = [];
    currentIndex = -1;
    truncated = false;
    if (!query) {
      paintAll();
      updateCounter();
      return;
    }

    const targets = targetPanes();
    const collected = [];
    for (const pane of targets) {
      const docSnapshot = pane.doc;
      if (!docSnapshot) continue;
      const numPages = docSnapshot.numPages;
      for (let pageNum = 1; pageNum <= numPages; pageNum++) {
        if (token !== searchToken || pane.doc !== docSnapshot) return;
        const entry = await extractPageIndex(pane, pageNum);
        if (token !== searchToken || pane.doc !== docSnapshot) return;
        if (!entry || !entry.lower) continue;
        let pos = 0;
        while ((pos = entry.lower.indexOf(query, pos)) !== -1) {
          const rects = estimateRects(entry, pos, pos + query.length);
          if (rects.length) collected.push({ pane, page: pageNum, rects });
          pos += Math.max(1, query.length);
          if (collected.length >= MAX_RESULTS) {
            truncated = true;
            break;
          }
        }
        if (truncated) break;
      }
      if (truncated) break;
    }

    if (token !== searchToken) return;
    matches = collected;
    if (matches.length) {
      if (jumpFirst) jumpToMatch(0);
      else {
        currentIndex = 0;
        paintAll();
        updateCounter();
      }
    } else {
      paintAll();
      updateCounter();
    }
  }

  function scheduleSearch(jumpFirst = true) {
    const token = ++searchToken;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(token, jumpFirst), 150);
  }

  function open() {
    bar.hidden = false;
    openBtn?.setAttribute('aria-pressed', 'true');
    input.focus();
    input.select();
    if (input.value.trim()) scheduleSearch(false);
  }

  function close() {
    if (bar.hidden) return false;
    searchToken++;
    clearTimeout(searchTimer);
    bar.hidden = true;
    openBtn?.setAttribute('aria-pressed', 'false');
    matches = [];
    currentIndex = -1;
    truncated = false;
    paintAll();
    updateCounter();
    return true;
  }

  for (const pane of panes) {
    pane.bus.on('pagerendered', ({ source }) => {
      if (!bar.hidden && matches.length && source.div) paintPage(pane, source.div);
    });
    pane.bus.on('textlayerrendered', ({ source }) => {
      if (!bar.hidden && matches.length && source.div) paintPage(pane, source.div);
    });
  }

  openBtn.onclick = () => (bar.hidden ? open() : close());
  closeBtn.onclick = () => close();
  input.oninput = () => scheduleSearch(true);
  scopeSelect.onchange = () => scheduleSearch(true);
  prevBtn.onclick = () => jumpToMatch(currentIndex - 1);
  nextBtn.onclick = () => jumpToMatch(currentIndex + 1);
  input.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!matches.length) runSearch(++searchToken, true);
      else jumpToMatch(event.shiftKey ? currentIndex - 1 : currentIndex + 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };

  return {
    open,
    close,
    isOpen: () => !bar.hidden,
    clearDoc,
    refresh() {
      searchToken++;
      clearTimeout(searchTimer);
      if (!bar.hidden && input.value.trim()) scheduleSearch(false);
      else {
        matches = [];
        currentIndex = -1;
        truncated = false;
        paintAll();
        updateCounter();
      }
    },
  };
}
