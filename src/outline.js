export function setupOutline({ panes, onAfterNavigate }) {
  const drawers = new Map();
  const tokens = new Map();

  for (const pane of panes) {
    const drawer = document.createElement('aside');
    drawer.className = 'pane-outline';
    drawer.hidden = true;
    drawer.setAttribute('aria-label', '文档目录');
    drawer.innerHTML = `<div class="pane-outline-head"><span>文档目录</span><button type="button" class="icon-btn outline-close" aria-label="关闭目录">×</button></div><div class="pane-outline-list"></div>`;
    pane.root.querySelector('.reading-surface').append(drawer);
    drawer.querySelector('.outline-close').onclick = () => setDrawerOpen(pane, false);
    drawers.set(pane.id, drawer);
    tokens.set(pane.id, 0);
  }

  function outlineButton(pane) {
    return pane.root.querySelector('[data-pane-action="outline"]');
  }

  function setDrawerOpen(pane, open) {
    const drawer = drawers.get(pane.id);
    const btn = outlineButton(pane);
    if (!drawer || !btn) return;
    drawer.hidden = !open;
    btn.setAttribute('aria-pressed', String(open));
  }

  function renderItems(listEl, items, pane, expectedDoc, depth = 0) {
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'outline-item';
      btn.style.paddingLeft = `${10 + depth * 14}px`;
      btn.textContent = item.title || '未命名章节';
      btn.title = btn.textContent;
      btn.onclick = async () => {
        if (!item.dest || pane.doc !== expectedDoc) return;
        const prevScale = pane.viewer.currentScale;
        try {
          pane.muteUntil = performance.now() + 300;
          await pane.linkService.goToDestination(item.dest);
          if (pane.doc !== expectedDoc) return;
          onAfterNavigate?.(pane, prevScale);
        } catch {
          // 忽略部分 PDF 损坏的跳转锚点
        }
      };
      listEl.append(btn);
      if (item.items?.length) renderItems(listEl, item.items, pane, expectedDoc, depth + 1);
    }
  }

  async function loadOutline(pane) {
    const token = (tokens.get(pane.id) || 0) + 1;
    tokens.set(pane.id, token);
    const drawer = drawers.get(pane.id);
    const btn = outlineButton(pane);
    const listEl = drawer.querySelector('.pane-outline-list');
    listEl.replaceChildren();
    setDrawerOpen(pane, false);
    const expectedDoc = pane.doc;
    if (!expectedDoc) {
      btn.disabled = true;
      btn.title = '打开 PDF 后可查看目录';
      return;
    }
    btn.disabled = true;
    btn.title = '正在读取目录…';
    try {
      const outline = await expectedDoc.getOutline();
      if (tokens.get(pane.id) !== token || pane.doc !== expectedDoc) return;
      if (outline && outline.length) {
        renderItems(listEl, outline, pane, expectedDoc);
        btn.disabled = false;
        btn.title = '查看 PDF 章节目录';
      } else {
        const empty = document.createElement('p');
        empty.className = 'library-hint';
        empty.textContent = '此 PDF 没有内置章节目录。';
        listEl.append(empty);
        btn.disabled = true;
        btn.title = '此 PDF 无内置章节目录';
      }
    } catch {
      if (tokens.get(pane.id) !== token) return;
      btn.disabled = true;
      btn.title = '无法读取 PDF 目录';
    }
  }

  function toggleOutline(pane) {
    const drawer = drawers.get(pane.id);
    if (!drawer || outlineButton(pane)?.disabled) return;
    setDrawerOpen(pane, drawer.hidden);
  }

  function closeAll() {
    let closed = false;
    for (const pane of panes) {
      const drawer = drawers.get(pane.id);
      if (drawer && !drawer.hidden) {
        setDrawerOpen(pane, false);
        closed = true;
      }
    }
    return closed;
  }

  return { loadOutline, toggleOutline, closeAll };
}
