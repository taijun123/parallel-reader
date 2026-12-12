import { setupMarkLibrary } from './mark-library.js';

const PATH_MIME = 'application/x-parallel-reader-path';
const CJK_RE = /[\u4e00-\u9fff]/;

function dirOf(path) {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx) : '';
}

function baseName(path) {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

export function setupLibrary({
  load,
  onOpenPair,
  onBeforeSingleOpen,
  onPairSwapped,
  onActivePairChange,
  onSessionEpochChange,
  onSidebarToggle,
  getActivePaneId,
  getOpenPaths,
  onPathsMutated,
  notify,
}) {
  const $ = s => document.querySelector(s);
  const sidebar = $('#library');

  let entries = [];
  let pairs = [];
  let suggestions = [];
  const dismissedSuggestions = new Set();
  const closedFolders = new Set();

  let currentFolder = '';
  let importFolderOverride = null;
  let activePairId = null;
  let refreshSeq = 0;
  const openTokens = [0, 0];
  const openControllers = [null, null];
  let openPaths = [null, null];

  sidebar.innerHTML = `
    <div class="library-heading">
      <b>文档库</b>
      <button id="library-refresh" class="quiet" type="button" title="刷新目录">刷新</button>
    </div>
    <div class="library-tabs" role="tablist" aria-label="侧栏内容">
      <button id="documents-tab" type="button" role="tab" aria-selected="true" aria-controls="documents-panel">文档</button>
      <button id="marks-tab" type="button" role="tab" aria-selected="false" aria-controls="marks-panel" tabindex="-1">批注 <span id="marks-count" class="tab-badge" hidden>0</span></button>
    </div>
    <section id="documents-panel" role="tabpanel" aria-labelledby="documents-tab">
      <label class="library-search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></svg>
        <input type="search" id="library-search" aria-label="搜索文档" placeholder="搜索文档或配对" />
      </label>
      <div class="library-actions">
        <button id="folder-new" class="quiet" type="button">＋ 新建文件夹</button>
        <button id="library-import" class="quiet" type="button">导入 PDF</button>
      </div>
      <div id="library-target-hint" class="library-target-hint">导入目录：根目录</div>
      <div id="pair-suggestions" class="pair-suggestions" hidden></div>
      <div id="library-tree"></div>
      <input id="library-files" type="file" accept=".pdf,application/pdf" multiple hidden />
    </section>
    <section id="marks-panel" role="tabpanel" aria-labelledby="marks-tab" hidden></section>
  `;

  const updateMarkLibrary = setupMarkLibrary(sidebar, notify);

  const toggleBtn = $('#library-toggle');
  function setVisible(visible, persist = false) {
    sidebar.hidden = !visible;
    toggleBtn?.setAttribute('aria-expanded', String(visible));
    if (persist) onSidebarToggle?.(visible);
  }
  if (toggleBtn) {
    toggleBtn.onclick = () => {
      autoCollapsedNarrow = false;
      setVisible(sidebar.hidden, true);
    };
  }
  const narrow = matchMedia('(max-width:860px)');
  let autoCollapsedNarrow = false;
  if (narrow.matches) {
    autoCollapsedNarrow = true;
    setVisible(false, false);
  }
  narrow.addEventListener('change', () => {
    if (narrow.matches) {
      if (!sidebar.hidden) {
        autoCollapsedNarrow = true;
        setVisible(false, false);
      }
    } else if (autoCollapsedNarrow) {
      autoCollapsedNarrow = false;
      setVisible(true, false);
    }
  });

  const tabs = [$('#documents-tab'), $('#marks-tab')];
  const panels = [$('#documents-panel'), $('#marks-panel')];
  tabs.forEach((tab, index) => {
    tab.onclick = () => {
      tabs.forEach((item, i) => {
        item.setAttribute('aria-selected', String(i === index));
        item.tabIndex = i === index ? 0 : -1;
        panels[i].hidden = i !== index;
      });
      if (index === 1) updateMarkLibrary();
    };
    tab.onkeydown = event => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index];
      next.focus();
      next.click();
    };
  });

  const contextMenu = document.createElement('div');
  contextMenu.className = 'context-menu';
  contextMenu.hidden = true;
  document.body.append(contextMenu);

  function closeContextMenu() {
    contextMenu.hidden = true;
    contextMenu.replaceChildren();
  }
  document.addEventListener('pointerdown', e => {
    if (!contextMenu.hidden && !contextMenu.contains(e.target) && !e.target.closest('.row-more-btn')) {
      closeContextMenu();
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !contextMenu.hidden) closeContextMenu();
  });

  function openContextMenu(anchorBtn, items) {
    closeContextMenu();
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      if (item.danger) btn.className = 'danger';
      btn.textContent = item.label;
      btn.onclick = () => {
        closeContextMenu();
        item.action();
      };
      contextMenu.append(btn);
    }
    const rect = anchorBtn.getBoundingClientRect();
    contextMenu.hidden = false;
    const x = Math.min(window.innerWidth - contextMenu.offsetWidth - 8, Math.max(8, rect.right - contextMenu.offsetWidth));
    const y = Math.min(window.innerHeight - contextMenu.offsetHeight - 8, rect.bottom + 4);
    contextMenu.style.left = `${x}px`;
    contextMenu.style.top = `${y}px`;
  }

  const dialogsRoot = document.createElement('div');
  dialogsRoot.innerHTML = `
    <dialog id="new-folder-dialog" aria-labelledby="new-folder-title">
      <form id="new-folder-form">
        <button type="button" class="dialog-close" data-close-dialog="new-folder-dialog" aria-label="关闭">×</button>
        <h2 id="new-folder-title">新建文件夹</h2>
        <label class="form-field"><span>父级位置</span><select id="new-folder-parent"></select></label>
        <label class="form-field"><span>文件夹名称</span><input id="new-folder-name" placeholder="输入文件夹名称" required /></label>
        <p id="new-folder-error" class="dialog-error" role="alert"></p>
        <div class="dialog-actions">
          <button type="button" class="quiet" data-close-dialog="new-folder-dialog">取消</button>
          <button type="submit" class="primary">创建</button>
        </div>
      </form>
    </dialog>

    <dialog id="move-dialog" aria-labelledby="move-title">
      <form id="move-form">
        <button type="button" class="dialog-close" data-close-dialog="move-dialog" aria-label="关闭">×</button>
        <h2 id="move-title">移动 PDF</h2>
        <p id="move-desc" class="dialog-hint"></p>
        <label class="form-field"><span>目标文件夹</span><select id="move-target"></select></label>
        <p id="move-error" class="dialog-error" role="alert"></p>
        <div class="dialog-actions">
          <button type="button" class="quiet" data-close-dialog="move-dialog">取消</button>
          <button type="submit" class="primary">确认移动</button>
        </div>
      </form>
    </dialog>

    <dialog id="pair-dialog" aria-labelledby="pair-title">
      <form id="pair-form">
        <button type="button" class="dialog-close" data-close-dialog="pair-dialog" aria-label="关闭">×</button>
        <h2 id="pair-title">关联原文与译文</h2>
        <p class="dialog-hint">关联后点击配对卡片即可同时在左栏打开原文、右栏打开译文，并自动记住上次阅读进度。</p>
        <label class="form-field"><span>左栏（原文）</span><select id="pair-left-select"></select></label>
        <label class="form-field"><span>右栏（译文）</span><select id="pair-right-select"></select></label>
        <div style="margin:-4px 0 10px;display:flex;justify-content:flex-end;">
          <button type="button" id="pair-swap-selects" class="quiet">⇄ 互换左右</button>
        </div>
        <label class="form-field"><span>组合显示名称（可选）</span><input id="pair-title-input" maxlength="200" placeholder="留空则默认显示原文文件名" /></label>
        <p id="pair-error" class="dialog-error" role="alert"></p>
        <div class="dialog-actions">
          <button type="button" class="quiet" data-close-dialog="pair-dialog">取消</button>
          <button type="submit" class="primary">确认关联</button>
        </div>
      </form>
    </dialog>

    <dialog id="rename-dialog" aria-labelledby="rename-title">
      <form id="rename-form">
        <button type="button" class="dialog-close" data-close-dialog="rename-dialog" aria-label="关闭">×</button>
        <h2 id="rename-title">重命名</h2>
        <label class="form-field"><span>新名称</span><input id="rename-input" required /></label>
        <p id="rename-error" class="dialog-error" role="alert"></p>
        <div class="dialog-actions">
          <button type="button" class="quiet" data-close-dialog="rename-dialog">取消</button>
          <button type="submit" class="primary">保存</button>
        </div>
      </form>
    </dialog>

    <dialog id="pair-title-dialog" aria-labelledby="pair-title-edit-heading">
      <form id="pair-title-form">
        <button type="button" class="dialog-close" data-close-dialog="pair-title-dialog" aria-label="关闭">×</button>
        <h2 id="pair-title-edit-heading">编辑对读组合名称</h2>
        <label class="form-field"><span>显示名称（留空恢复默认）</span><input id="pair-title-edit-input" maxlength="200" /></label>
        <p id="pair-title-error" class="dialog-error" role="alert"></p>
        <div class="dialog-actions">
          <button type="button" class="quiet" data-close-dialog="pair-title-dialog">取消</button>
          <button type="submit" class="primary">保存</button>
        </div>
      </form>
    </dialog>

    <dialog id="delete-dialog" aria-labelledby="delete-title">
      <h2 id="delete-title">确认从文档库删除</h2>
      <p id="delete-desc" class="dialog-hint"></p>
      <p id="delete-error" class="dialog-error" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="quiet" data-close-dialog="delete-dialog">取消</button>
        <button type="button" id="delete-confirm-btn" class="primary" style="background:var(--danger)">确认删除</button>
      </div>
    </dialog>
  `;
  document.body.append(dialogsRoot);
  dialogsRoot.querySelectorAll('[data-close-dialog]').forEach(btn => {
    btn.onclick = () => document.getElementById(btn.dataset.closeDialog)?.close();
  });

  async function api(path, options) {
    const res = await fetch(path, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '操作失败');
    return data;
  }
  const post = (path, data) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const patch = (path, data) => api(path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const del = path => api(path, { method: 'DELETE' });

  function folders(nodes = entries, depth = 0, result = [{ path: '', label: '文档目录（根目录）' }]) {
    for (const item of nodes) {
      if (item.type === 'folder') {
        result.push({ path: item.path, label: `${'　'.repeat(depth)}${item.path}` });
        folders(item.children, depth + 1, result);
      }
    }
    return result;
  }

  function collectPdfs(nodes = entries, out = []) {
    for (const item of nodes) {
      if (item.type === 'pdf') out.push(item);
      else if (item.type === 'folder' && item.children) collectPdfs(item.children, out);
    }
    return out;
  }

  function fillFolderSelect(select, value = currentFolder) {
    const opts = folders();
    select.replaceChildren(...opts.map(f => new Option(f.label, f.path)));
    select.value = opts.some(f => f.path === value) ? value : '';
  }

  function updateTargetHint() {
    $('#library-target-hint').textContent = `导入目录：${currentFolder || '根目录'}`;
    $('#library-target-hint').title = currentFolder || '根目录';
  }

  function findMatchingPair(leftPath, rightPath) {
    if (!leftPath || !rightPath) return null;
    return pairs.find(p => p.leftPath === leftPath && p.rightPath === rightPath) || null;
  }

  function updatePairHeaderControls() {
    const paths = getOpenPaths?.() || openPaths;
    const [leftPath, rightPath] = paths;
    const pairBtn = $('#pair-current');
    const pairPill = $('#active-pair-pill');
    const exactPair = findMatchingPair(leftPath, rightPath);
    const reversePair = !exactPair && leftPath && rightPath ? findMatchingPair(rightPath, leftPath) : null;
    const matched = exactPair || reversePair;
    activePairId = matched ? matched.id : null;
    onActivePairChange?.(matched || null);

    if (matched) {
      pairBtn.hidden = true;
      pairPill.hidden = false;
      const displayName = matched.title || baseName(matched.leftPath).replace(/\.pdf$/i, '');
      pairPill.textContent = reversePair ? `已关联（反向）：${displayName}` : `对读中：${displayName}`;
      pairPill.title = `${matched.leftPath} ↔ ${matched.rightPath}`;
    } else if (leftPath && rightPath && leftPath !== rightPath) {
      const leftTaken = pairs.some(p => p.leftPath === leftPath || p.rightPath === leftPath);
      const rightTaken = pairs.some(p => p.leftPath === rightPath || p.rightPath === rightPath);
      pairPill.hidden = true;
      pairBtn.hidden = leftTaken || rightTaken;
    } else {
      pairBtn.hidden = true;
      pairPill.hidden = true;
    }
  }

  $('#pair-current').onclick = async () => {
    const [leftPath, rightPath] = getOpenPaths?.() || openPaths;
    if (!leftPath || !rightPath || leftPath === rightPath) return;
    try {
      const created = await post('/api/pairs', { leftPath, rightPath });
      await refresh();
      onActivePairChange?.(created);
      notify('已关联当前原文与译文');
    } catch (e) {
      notify(e.message);
    }
  };

  async function refresh() {
    const seq = ++refreshSeq;
    const [libData, pairData] = await Promise.all([api('/api/library'), api('/api/pairs')]);
    if (seq !== refreshSeq) return;
    entries = libData.entries || [];
    pairs = pairData.pairs || [];
    suggestions = pairData.suggestions || [];
    if (currentFolder && !folders().some(f => f.path === currentFolder)) currentFolder = '';
    updateTargetHint();
    renderSuggestions();
    render();
    updatePairHeaderControls();
  }

  function createTaggedFileLine(tagText, tagClass, displayText, fullPath) {
    const line = document.createElement('div');
    line.className = 'pair-card-line';
    const tag = document.createElement('span');
    tag.className = `pane-tag ${tagClass}`;
    tag.textContent = tagText;
    const text = document.createElement('span');
    text.textContent = displayText;
    text.title = fullPath;
    line.append(tag, text);
    return line;
  }

  function renderSuggestions() {
    const container = $('#pair-suggestions');
    const visible = suggestions.filter(s => !dismissedSuggestions.has(`${s.leftPath}|${s.rightPath}`));
    if (!visible.length) {
      container.hidden = true;
      container.replaceChildren();
      return;
    }
    container.hidden = false;
    container.replaceChildren();

    const head = document.createElement('div');
    head.className = 'pair-suggestions-head';
    const headTitle = document.createElement('span');
    headTitle.textContent = `发现 ${visible.length} 组疑似原译文`;
    head.append(headTitle);

    if (visible.length > 1) {
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = 'quiet';
      allBtn.style.padding = '1px 6px';
      allBtn.style.fontSize = '11px';
      allBtn.textContent = '全部确认';
      allBtn.onclick = async () => {
        for (const s of visible) {
          try { await post('/api/pairs', { leftPath: s.leftPath, rightPath: s.rightPath }); } catch {}
        }
        await refresh();
        notify('已确认全部推荐配对');
      };
      head.append(allBtn);
    }
    container.append(head);

    for (const item of visible) {
      const box = document.createElement('div');
      box.className = 'pair-suggestion-item';

      const files = document.createElement('div');
      files.className = 'pair-suggestion-files';

      const s1 = document.createElement('span');
      s1.title = item.leftPath;
      const b1 = document.createElement('b');
      b1.className = 'pane-tag left';
      b1.textContent = '原';
      s1.append(b1, ' ', baseName(item.leftPath));

      const s2 = document.createElement('span');
      s2.title = item.rightPath;
      const b2 = document.createElement('b');
      b2.className = 'pane-tag right';
      b2.textContent = '译';
      s2.append(b2, ' ', baseName(item.rightPath));

      files.append(s1, s2);

      const meta = document.createElement('div');
      meta.className = 'pair-suggestion-meta';
      const reason = document.createElement('span');
      reason.textContent = item.reason;

      const btns = document.createElement('div');
      btns.className = 'pair-suggestion-btns';
      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'confirm-btn';
      confirmBtn.textContent = '确认配对';
      confirmBtn.onclick = async () => {
        try {
          await post('/api/pairs', { leftPath: item.leftPath, rightPath: item.rightPath });
          await refresh();
          notify('已建立原译文配对');
        } catch (e) { notify(e.message); }
      };
      const ignoreBtn = document.createElement('button');
      ignoreBtn.type = 'button';
      ignoreBtn.textContent = '忽略';
      ignoreBtn.onclick = () => {
        dismissedSuggestions.add(`${item.leftPath}|${item.rightPath}`);
        renderSuggestions();
      };
      btns.append(ignoreBtn, confirmBtn);
      meta.append(reason, btns);
      box.append(files, meta);
      container.append(box);
    }
  }

  function render() {
    const tree = $('#library-tree');
    tree.replaceChildren();
    const query = $('#library-search').value.trim().toLocaleLowerCase();

    const pairByLeft = new Map(pairs.map(p => [p.leftPath, p]));
    const pairedPaths = new Set();
    for (const p of pairs) {
      pairedPaths.add(p.leftPath);
      pairedPaths.add(p.rightPath);
    }

    const pairMatchesQuery = p => !query ||
      p.title.toLocaleLowerCase().includes(query) ||
      p.leftPath.toLocaleLowerCase().includes(query) ||
      p.rightPath.toLocaleLowerCase().includes(query);

    const nodeMatches = item => {
      if (!query) return true;
      if (item.type === 'pdf') {
        if (pairedPaths.has(item.path)) {
          const p = pairByLeft.get(item.path);
          return p ? pairMatchesQuery(p) : false;
        }
        return item.path.toLocaleLowerCase().includes(query);
      }
      return item.path.toLocaleLowerCase().includes(query) || item.children.some(nodeMatches);
    };

    const rootBtn = document.createElement('button');
    rootBtn.type = 'button';
    rootBtn.textContent = '全部文档（根目录）';
    rootBtn.className = 'folder-row';
    rootBtn.classList.toggle('selected', currentFolder === '');
    rootBtn.onclick = () => { currentFolder = ''; updateTargetHint(); render(); };
    bindDropTarget(rootBtn, '');
    if (!query) tree.append(rootBtn);

    const renderedPairs = new Set();

    function buildPairCard(pair) {
      const card = document.createElement('div');
      card.className = 'library-pair-card';
      card.dataset.pairId = pair.id;
      const isOpened = openPaths[0] === pair.leftPath && openPaths[1] === pair.rightPath;
      card.classList.toggle('opened', isOpened);
      card.tabIndex = 0;

      const titleText = pair.title || baseName(pair.leftPath).replace(/\.pdf$/i, '');
      const top = document.createElement('div');
      top.className = 'pair-card-top';
      const titleEl = document.createElement('span');
      titleEl.className = 'pair-card-title';
      titleEl.textContent = titleText;
      titleEl.title = `${pair.leftPath} ↔ ${pair.rightPath}`;
      top.append(titleEl);
      if (isOpened) {
        const badge = document.createElement('span');
        badge.className = 'pair-card-badge';
        badge.textContent = '阅读中';
        top.append(badge);
      }

      const lines = document.createElement('div');
      lines.className = 'pair-card-lines';
      const rightLabel = dirOf(pair.rightPath) === dirOf(pair.leftPath) ? baseName(pair.rightPath) : pair.rightPath;
      lines.append(
        createTaggedFileLine('原', 'left', baseName(pair.leftPath), pair.leftPath),
        createTaggedFileLine('译', 'right', rightLabel, pair.rightPath),
      );

      const actions = document.createElement('div');
      actions.className = 'pair-card-actions';

      const swapBtn = document.createElement('button');
      swapBtn.type = 'button';
      swapBtn.textContent = '互换';
      swapBtn.title = '互换此配对的左右文档';
      swapBtn.onclick = async e => {
        e.stopPropagation();
        try {
          const updated = await patch('/api/pairs', { id: pair.id, swap: true });
          if (typeof updated?.sessionEpoch === 'number') onSessionEpochChange?.(updated.sessionEpoch);
          await refresh();
          if (openPaths[0] === pair.leftPath && openPaths[1] === pair.rightPath) {
            await onPairSwapped?.(updated);
          }
          notify('已互换左右对应文档');
        } catch (err) { notify(err.message); }
      };

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.textContent = '改名';
      renameBtn.onclick = e => {
        e.stopPropagation();
        const latest = pairs.find(p => p.id === pair.id) || pair;
        openPairTitleDialog(latest);
      };

      const unlinkBtn = document.createElement('button');
      unlinkBtn.type = 'button';
      unlinkBtn.textContent = '解绑';
      unlinkBtn.onclick = async e => {
        e.stopPropagation();
        try {
          const res = await del(`/api/pairs?id=${encodeURIComponent(pair.id)}`);
          if (typeof res?.sessionEpoch === 'number') onSessionEpochChange?.(res.sessionEpoch);
          await refresh();
          notify('已解除原译文关联（文档仍保留在库中）');
        } catch (err) { notify(err.message); }
      };

      actions.append(swapBtn, renameBtn, unlinkBtn);
      card.append(top, lines, actions);

      // 点击和回车始终读取 pairs 中最新记录（防止闭包引用旧页码快照）
      const openLatest = () => {
        const latest = pairs.find(p => p.id === pair.id) || pair;
        onOpenPair(latest);
      };
      card.onclick = openLatest;
      card.onkeydown = e => {
        if (e.target !== card) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openLatest();
        }
      };
      return card;
    }

    function add(nodes, parent, folderPath = '') {
      for (const item of nodes.filter(nodeMatches)) {
        if (item.type === 'folder') {
          const details = document.createElement('details');
          details.open = Boolean(query) || !closedFolders.has(item.path);
          details.ontoggle = () => {
            if (query || !details.isConnected) return;
            if (details.open) closedFolders.delete(item.path);
            else closedFolders.add(item.path);
          };

          const summaryRow = document.createElement('summary');
          summaryRow.className = 'folder-summary-row';
          summaryRow.classList.toggle('selected', currentFolder === item.path);
          summaryRow.title = item.path;

          const nameLabel = document.createElement('span');
          nameLabel.className = 'folder-name-label';
          nameLabel.textContent = item.name;

          summaryRow.onclick = e => {
            if (e.target.closest('.row-more-btn')) {
              e.preventDefault();
              return;
            }
            currentFolder = item.path;
            updateTargetHint();
            tree.querySelectorAll('.selected').forEach(el => el.classList.remove('selected'));
            summaryRow.classList.add('selected');
          };

          const more = document.createElement('button');
          more.type = 'button';
          more.className = 'row-more-btn';
          more.textContent = '⋯';
          more.setAttribute('aria-label', `${item.name} 文件夹操作`);
          more.onclick = e => {
            e.preventDefault();
            e.stopPropagation();
            openContextMenu(more, [
              { label: '在此导入 PDF', action: () => { currentFolder = item.path; updateTargetHint(); $('#library-files').click(); } },
              { label: '新建子文件夹', action: () => openNewFolderDialog(item.path) },
              { label: '重命名文件夹', action: () => openRenameDialog(item.path, item.name, true) },
              { label: '删除文件夹', danger: true, action: () => openDeleteDialog(item.path, item.name, true, item) },
            ]);
          };

          summaryRow.append(nameLabel, more);
          bindDropTarget(summaryRow, item.path);

          const children = document.createElement('div');
          children.className = 'library-folder-children';
          details.append(summaryRow, children);
          add(item.children, children, item.path);
          parent.append(details);
        } else {
          if (pairedPaths.has(item.path)) {
            const pair = pairByLeft.get(item.path);
            if (pair && !renderedPairs.has(pair.id) && pairMatchesQuery(pair)) {
              renderedPairs.add(pair.id);
              parent.append(buildPairCard(pair));
            }
            continue;
          }

          const row = document.createElement('div');
          row.className = 'library-file';
          row.dataset.path = item.path;
          row.draggable = true;

          row.ondragstart = e => {
            e.dataTransfer.setData(PATH_MIME, item.path);
            e.dataTransfer.effectAllowed = 'move';
          };
          row.ondragover = e => {
            if (!e.dataTransfer.types.includes(PATH_MIME)) return;
            e.preventDefault();
            row.classList.add('drop-target');
          };
          row.ondragleave = () => row.classList.remove('drop-target');
          row.ondrop = e => {
            row.classList.remove('drop-target');
            const dragged = e.dataTransfer.getData(PATH_MIME);
            if (!dragged || dragged === item.path) return;
            e.preventDefault();
            e.stopPropagation();
            const firstIsCjk = CJK_RE.test(baseName(dragged));
            const secondIsCjk = CJK_RE.test(item.name);
            const [leftInit, rightInit] = firstIsCjk && !secondIsCjk ? [item.path, dragged] : [dragged, item.path];
            openPairDialog(leftInit, rightInit);
          };

          const top = document.createElement('div');
          top.className = 'library-file-top';

          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'library-file-open';
          openBtn.title = `点击打开 ${item.path}`;
          openBtn.onclick = () => {
            const targetPane = !openPaths[0] ? 0 : !openPaths[1] ? 1 : (getActivePaneId?.() ?? 0);
            open(item.path, targetPane);
          };

          if (openPaths[0] === item.path) {
            const tag = document.createElement('span');
            tag.className = 'pane-tag left';
            tag.textContent = '左栏';
            openBtn.append(tag);
          } else if (openPaths[1] === item.path) {
            const tag = document.createElement('span');
            tag.className = 'pane-tag right';
            tag.textContent = '右栏';
            openBtn.append(tag);
          }

          const nameSpan = document.createElement('span');
          nameSpan.className = 'library-file-name';
          nameSpan.textContent = item.name;
          openBtn.append(nameSpan);

          const more = document.createElement('button');
          more.type = 'button';
          more.className = 'row-more-btn';
          more.textContent = '⋯';
          more.setAttribute('aria-label', `${item.name} 更多操作`);
          more.onclick = e => {
            e.stopPropagation();
            openContextMenu(more, [
              { label: '重命名', action: () => openRenameDialog(item.path, item.name, false) },
              { label: '移动到文件夹', action: () => openMoveDialog(item.path) },
              { label: '从文档库删除', danger: true, action: () => openDeleteDialog(item.path, item.name, false, item) },
            ]);
          };

          top.append(openBtn, more);

          const actions = document.createElement('div');
          actions.className = 'library-file-actions';
          for (const [label, fn] of [
            ['左栏', () => open(item.path, 0)],
            ['右栏', () => open(item.path, 1)],
            ['配对', () => openPairDialog(item.path)],
          ]) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'quiet';
            b.textContent = label;
            b.onclick = fn;
            actions.append(b);
          }

          row.append(top, actions);
          parent.append(row);
        }
      }

      if (!folderPath) {
        for (const pair of pairs) {
          if (!renderedPairs.has(pair.id) && pairMatchesQuery(pair)) {
            renderedPairs.add(pair.id);
            parent.append(buildPairCard(pair));
          }
        }
      }
    }

    add(entries, tree, '');
    if (!entries.length || (query && !tree.children.length)) {
      const empty = document.createElement('p');
      empty.className = 'library-hint';
      empty.textContent = query ? '没有找到匹配的文档或配对。' : '目录为空，点击“导入 PDF”或直接拖入文件开始阅读。';
      tree.append(empty);
    }
  }

  function bindDropTarget(el, targetFolder) {
    el.ondragover = e => {
      if (e.dataTransfer.types.includes(PATH_MIME) || e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        el.classList.add('drop-target');
      }
    };
    el.ondragleave = () => el.classList.remove('drop-target');
    el.ondrop = async e => {
      el.classList.remove('drop-target');
      const draggedPath = e.dataTransfer.getData(PATH_MIME);
      if (draggedPath) {
        e.preventDefault();
        e.stopPropagation();
        if (dirOf(draggedPath) === targetFolder) return;
        try {
          const moved = await post('/api/move', { path: draggedPath, folder: targetFolder });
          if (typeof moved?.sessionEpoch === 'number') onSessionEpochChange?.(moved.sessionEpoch);
          onPathsMutated?.([{ oldPath: draggedPath, newPath: moved.path }]);
          await refresh();
          notify('文档已移动');
        } catch (err) { notify(err.message); }
        return;
      }
      if (e.dataTransfer.files?.length) {
        e.preventDefault();
        e.stopPropagation();
        await importFiles([...e.dataTransfer.files], null, targetFolder);
      }
    };
  }

  function openNewFolderDialog(parent = currentFolder) {
    const dlg = $('#new-folder-dialog');
    fillFolderSelect($('#new-folder-parent'), parent);
    $('#new-folder-name').value = '';
    $('#new-folder-error').textContent = '';
    dlg.showModal();
    $('#new-folder-name').focus();
  }
  $('#new-folder-form').onsubmit = async e => {
    e.preventDefault();
    const err = $('#new-folder-error');
    err.textContent = '';
    try {
      const data = await post('/api/folders', { parent: $('#new-folder-parent').value, name: $('#new-folder-name').value.trim() });
      currentFolder = data.path;
      dlgClose('new-folder-dialog');
      await refresh();
      notify(`已创建文件夹：${data.path}`);
    } catch (error) {
      err.textContent = error.message;
    }
  };

  let movingPath = '';
  function openMoveDialog(path) {
    movingPath = path;
    $('#move-desc').textContent = `文档：${path}`;
    fillFolderSelect($('#move-target'), dirOf(path));
    $('#move-error').textContent = '';
    $('#move-dialog').showModal();
  }
  $('#move-form').onsubmit = async e => {
    e.preventDefault();
    const err = $('#move-error');
    err.textContent = '';
    try {
      const moved = await post('/api/move', { path: movingPath, folder: $('#move-target').value });
      if (typeof moved?.sessionEpoch === 'number') onSessionEpochChange?.(moved.sessionEpoch);
      dlgClose('move-dialog');
      onPathsMutated?.([{ oldPath: movingPath, newPath: moved.path }]);
      await refresh();
      notify('文档已移动');
    } catch (error) { err.textContent = error.message; }
  };

  function openPairDialog(firstPath, secondPath = null) {
    const allPdfs = collectPdfs();
    const pairedSet = new Set();
    for (const p of pairs) {
      pairedSet.add(p.leftPath);
      pairedSet.add(p.rightPath);
    }
    const candidates = allPdfs.filter(item => !pairedSet.has(item.path) || item.path === firstPath || item.path === secondPath);
    if (candidates.length < 2) {
      notify('暂无足够未配对的 PDF 可供关联');
      return;
    }
    const leftSel = $('#pair-left-select');
    const rightSel = $('#pair-right-select');
    const opts = candidates.map(item => new Option(item.path, item.path));
    leftSel.replaceChildren(...opts.map(o => o.cloneNode(true)));
    rightSel.replaceChildren(...opts.map(o => o.cloneNode(true)));

    const firstIsCjk = CJK_RE.test(baseName(firstPath));
    if (!secondPath) {
      const dir = dirOf(firstPath);
      const sameDirOther = candidates.find(c => c.path !== firstPath && dirOf(c.path) === dir) || candidates.find(c => c.path !== firstPath);
      if (firstIsCjk && sameDirOther) {
        leftSel.value = sameDirOther.path;
        rightSel.value = firstPath;
      } else {
        leftSel.value = firstPath;
        rightSel.value = sameDirOther ? sameDirOther.path : firstPath;
      }
    } else {
      leftSel.value = firstPath;
      rightSel.value = secondPath;
    }

    $('#pair-title-input').value = '';
    $('#pair-error').textContent = '';
    $('#pair-dialog').showModal();
  }
  $('#pair-swap-selects').onclick = () => {
    const leftSel = $('#pair-left-select');
    const rightSel = $('#pair-right-select');
    const tmp = leftSel.value;
    leftSel.value = rightSel.value;
    rightSel.value = tmp;
  };
  $('#pair-form').onsubmit = async e => {
    e.preventDefault();
    const err = $('#pair-error');
    err.textContent = '';
    const leftPath = $('#pair-left-select').value;
    const rightPath = $('#pair-right-select').value;
    if (leftPath === rightPath) {
      err.textContent = '原文与译文不能是同一份文档';
      return;
    }
    try {
      await post('/api/pairs', { leftPath, rightPath, title: $('#pair-title-input').value.trim() });
      dlgClose('pair-dialog');
      await refresh();
      notify('已建立原译文配对');
    } catch (error) { err.textContent = error.message; }
  };

  let renamingTarget = null;
  function openRenameDialog(path, currentName, isDir) {
    renamingTarget = { path, isDir };
    $('#rename-title').textContent = isDir ? '重命名文件夹' : '重命名 PDF';
    $('#rename-input').value = isDir ? currentName : currentName.replace(/\.pdf$/i, '');
    $('#rename-error').textContent = '';
    $('#rename-dialog').showModal();
    $('#rename-input').select();
  }
  $('#rename-form').onsubmit = async e => {
    e.preventDefault();
    if (!renamingTarget) return;
    const err = $('#rename-error');
    err.textContent = '';
    try {
      const res = await post('/api/rename', { path: renamingTarget.path, newName: $('#rename-input').value.trim() });
      if (typeof res?.sessionEpoch === 'number') onSessionEpochChange?.(res.sessionEpoch);
      if (renamingTarget.isDir && currentFolder === renamingTarget.path) currentFolder = res.path;
      dlgClose('rename-dialog');
      onPathsMutated?.([{ oldPath: res.oldPath, newPath: res.path, isDir: renamingTarget.isDir }]);
      await refresh();
      notify('重命名成功');
    } catch (error) { err.textContent = error.message; }
  };

  let editingPairTitle = null;
  function openPairTitleDialog(pair) {
    editingPairTitle = pair;
    $('#pair-title-edit-input').value = pair.title || '';
    $('#pair-title-error').textContent = '';
    $('#pair-title-dialog').showModal();
    $('#pair-title-edit-input').select();
  }
  $('#pair-title-form').onsubmit = async e => {
    e.preventDefault();
    if (!editingPairTitle) return;
    const err = $('#pair-title-error');
    err.textContent = '';
    try {
      await patch('/api/pairs', { id: editingPairTitle.id, title: $('#pair-title-edit-input').value.trim() });
      dlgClose('pair-title-dialog');
      await refresh();
      notify('已更新对读名称');
    } catch (error) { err.textContent = error.message; }
  };

  function countNodeStats(node) {
    if (!node || node.type !== 'folder') return { files: 1, folders: 0 };
    let files = 0;
    let folderCount = 0;
    for (const child of node.children || []) {
      if (child.type === 'folder') {
        folderCount++;
        const sub = countNodeStats(child);
        files += sub.files;
        folderCount += sub.folders;
      } else {
        files++;
      }
    }
    return { files, folders: folderCount };
  }

  let deletingTarget = null;
  function openDeleteDialog(path, name, isDir, node = null) {
    deletingTarget = { path, isDir };
    $('#delete-title').textContent = isDir ? `删除文件夹“${name}”` : `删除文档“${name}”`;
    if (isDir) {
      const stats = countNodeStats(node);
      const affectedPairs = pairs.filter(p => p.leftPath.startsWith(`${path}/`) || p.rightPath.startsWith(`${path}/`)).length;
      $('#delete-desc').textContent = `将从文档库删除 ${stats.files} 份 PDF、${stats.folders} 个子文件夹，并解除 ${affectedPairs} 组关联（不影响原位置文件；若目录内含其他非 PDF 文件将被拒绝）。`;
    } else {
      $('#delete-desc').textContent = '此操作仅删除对读文档库内的副本（不影响原位置文件），若属于某组原译文配对也会解除关联。';
    }
    $('#delete-error').textContent = '';
    $('#delete-dialog').showModal();
  }
  $('#delete-confirm-btn').onclick = async () => {
    if (!deletingTarget) return;
    const err = $('#delete-error');
    err.textContent = '';
    try {
      const res = await post('/api/delete', { path: deletingTarget.path });
      if (typeof res?.sessionEpoch === 'number') onSessionEpochChange?.(res.sessionEpoch);
      if (deletingTarget.isDir && (currentFolder === deletingTarget.path || currentFolder.startsWith(`${deletingTarget.path}/`))) {
        currentFolder = '';
      }
      const deleted = deletingTarget;
      dlgClose('delete-dialog');
      onPathsMutated?.([{ deletedPath: deleted.path, isDir: deleted.isDir }]);
      await refresh();
      notify('已从文档库移除');
    } catch (error) { err.textContent = error.message; }
  };

  function dlgClose(id) {
    document.getElementById(id)?.close();
  }

  async function fetchLibraryFile(path, signal) {
    const res = await fetch(`/api/pdf?path=${encodeURIComponent(path)}`, { signal });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '读取失败');
    const blob = await res.blob();
    const file = new File([blob], baseName(path), { type: 'application/pdf' });
    file.libraryPath = path;
    return file;
  }

  async function open(path, pane) {
    const signal = onBeforeSingleOpen?.(pane);
    openControllers[pane]?.abort();
    const controller = new AbortController();
    openControllers[pane] = controller;
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const token = ++openTokens[pane];
    try {
      const file = await fetchLibraryFile(path, controller.signal);
      if (token !== openTokens[pane] || controller.signal.aborted) return false;
      await load(pane, file);
      if (narrow.matches) setVisible(false, false);
      return true;
    } catch (e) {
      if (e.name !== 'AbortError' && token === openTokens[pane]) notify(e.message);
      return false;
    } finally {
      if (openControllers[pane] === controller) openControllers[pane] = null;
    }
  }

  async function importFiles(files, pane = null, folder = currentFolder) {
    if (!files.length) return;
    const targetFolder = folder ?? currentFolder;
    if (targetFolder) {
      const parts = targetFolder.split('/');
      for (let i = 1; i <= parts.length; i++) closedFolders.delete(parts.slice(0, i).join('/'));
    }
    for (const file of files) {
      try {
        notify(`正在导入 ${file.name}…`);
        const data = await api(`/api/import?folder=${encodeURIComponent(targetFolder)}&name=${encodeURIComponent(file.name)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/pdf' },
          body: file,
        });
        await refresh();
        if (pane !== null) await open(data.path, pane);
        notify(`已导入 ${file.name}`);
      } catch (e) {
        notify(`${file.name}：${e.message}`);
      }
    }
  }

  const input = $('#library-files');
  $('#folder-new').onclick = () => openNewFolderDialog(currentFolder);
  $('#library-refresh').onclick = () => refresh().catch(e => notify(e.message));
  $('#library-import').onclick = () => {
    importFolderOverride = currentFolder;
    input.click();
  };
  input.onchange = () => {
    const files = [...input.files];
    const folder = importFolderOverride ?? currentFolder;
    importFolderOverride = null;
    input.value = '';
    if (files.length) importFiles(files, null, folder);
  };

  $('#library-search').oninput = () => render();

  window.addEventListener('reader-marks-change', () => {
    const docs = window.readerMarkState?.docs || [];
    const next = [docs[0]?.path || null, docs[1]?.path || null];
    if (next.some((p, i) => p !== openPaths[i])) {
      openPaths = next;
      render();
    }
    updatePairHeaderControls();
  });

  const readyPromise = refresh().catch(() => {
    $('#library-tree').textContent = '请通过本地服务启动以使用文档目录。';
  });

  return {
    ready: readyPromise,
    refresh,
    open,
    fetchLibraryFile,
    importFiles,
    getCurrentFolder: () => currentFolder,
    getPairs: () => pairs,
    getActivePairId: () => activePairId,
    setSidebarVisible: setVisible,
    isSidebarVisible: () => !sidebar.hidden,
    cancelOpen(pane) {
      openTokens[pane]++;
      openControllers[pane]?.abort();
    },
    syncLocalPairState(pairId, state) {
      if (!pairId || !state) return;
      const idx = pairs.findIndex(p => p.id === pairId);
      if (idx >= 0) {
        pairs[idx] = { ...pairs[idx], state: { ...pairs[idx].state, ...state } };
      }
    },
  };
}
