import { randomUUID } from 'node:crypto';
import { getDatabase } from './db.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const validUuid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value);

const CJK_RE = /[\u4e00-\u9fff]/;
const TRANS_SUFFIX_RE = /(?:[_\-\s]*(?:zh[-_]?cn|zh|cn|chs|chinese|translated|trans|译文|中文版|中译本|汉化)|[\(（]\s*(?:中文版?|译文|汉化|zh|cn)\s*[\)）])$/i;
const ARXIV_RE = /(?:^|[^0-9])(\d{4}\.\d{4,5})(?:v\d+)?(?:[^0-9]|$)/;

function splitDirAndStem(relativePath) {
  const slash = relativePath.lastIndexOf('/');
  const dir = slash >= 0 ? relativePath.slice(0, slash) : '';
  const name = slash >= 0 ? relativePath.slice(slash + 1) : relativePath;
  const stem = name.replace(/\.pdf$/i, '');
  return { dir, name, stem };
}

function stripTranslationSuffix(stem) {
  let current = stem;
  let stripped = false;
  for (let i = 0; i < 2; i++) {
    const next = current.replace(TRANS_SUFFIX_RE, '').trim();
    if (next && next !== current) {
      current = next;
      stripped = true;
    } else {
      break;
    }
  }
  return { base: current.toLowerCase(), stripped };
}

function extractArxiv(stem) {
  const match = ARXIV_RE.exec(stem);
  return match ? match[1] : null;
}

export function computePairSuggestions(unpairedPaths) {
  const byDir = new Map();
  for (const path of unpairedPaths) {
    const meta = splitDirAndStem(path);
    if (!byDir.has(meta.dir)) byDir.set(meta.dir, []);
    byDir.get(meta.dir).push({ path, ...meta, hasCjk: CJK_RE.test(meta.stem) });
  }

  const suggestions = [];
  const used = new Set();

  for (const items of byDir.values()) {
    const byBase = new Map();
    for (const item of items) {
      const { base, stripped } = stripTranslationSuffix(item.stem);
      item.stripped = stripped;
      if (!byBase.has(base)) byBase.set(base, []);
      byBase.get(base).push(item);
    }
    for (const group of byBase.values()) {
      if (group.length !== 2) continue;
      const [a, b] = group;
      if (used.has(a.path) || used.has(b.path)) continue;
      if (!a.stripped && !b.stripped && a.hasCjk === b.hasCjk) continue;
      const right = (b.stripped && !a.stripped) || (b.hasCjk && !a.hasCjk) ? b : a;
      const left = right === b ? a : b;
      used.add(left.path);
      used.add(right.path);
      suggestions.push({ leftPath: left.path, rightPath: right.path, reason: '同目录命名匹配' });
    }

    const byArxiv = new Map();
    for (const item of items) {
      if (used.has(item.path)) continue;
      const id = extractArxiv(item.stem);
      if (!id) continue;
      if (!byArxiv.has(id)) byArxiv.set(id, []);
      byArxiv.get(id).push(item);
    }
    for (const group of byArxiv.values()) {
      const nonCjk = group.filter(item => !item.hasCjk && !item.stripped);
      const cjk = group.filter(item => item.hasCjk || item.stripped);
      if (nonCjk.length === 1 && cjk.length === 1) {
        const left = nonCjk[0];
        const right = cjk[0];
        if (!used.has(left.path) && !used.has(right.path)) {
          used.add(left.path);
          used.add(right.path);
          suggestions.push({ leftPath: left.path, rightPath: right.path, reason: '同论文编号匹配' });
        }
      }
    }

    const remaining = items.filter(item => !used.has(item.path));
    const remNonCjk = remaining.filter(item => !item.hasCjk && !item.stripped);
    const remCjk = remaining.filter(item => item.hasCjk);
    if (remaining.length === 2 && remNonCjk.length === 1 && remCjk.length === 1) {
      used.add(remNonCjk[0].path);
      used.add(remCjk[0].path);
      suggestions.push({ leftPath: remNonCjk[0].path, rightPath: remCjk[0].path, reason: '同目录双语文件' });
    }
  }

  return suggestions;
}

function sanitizePairState(raw, base = {}) {
  if (!raw || typeof raw !== 'object') return base;
  const next = { ...base };
  for (const key of ['leftPage', 'rightPage']) {
    if (Number.isSafeInteger(raw[key]) && raw[key] >= 1) next[key] = raw[key];
  }
  for (const key of ['leftScrollTop', 'rightScrollTop', 'offset']) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) next[key] = raw[key];
  }
  for (const key of ['leftScale', 'rightScale']) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key]) && raw[key] >= 0.2 && raw[key] <= 5) {
      next[key] = raw[key];
    }
  }
  for (const key of ['syncScroll', 'syncZoom']) {
    if (typeof raw[key] === 'boolean') next[key] = raw[key];
  }
  if (raw.syncMode === 'page' || raw.syncMode === 'progress') {
    next.syncMode = raw.syncMode;
  }
  return next;
}

function swapPairStateFields(state) {
  if (!state || typeof state !== 'object') return {};
  const swapped = { ...state };
  if ('leftPage' in state || 'rightPage' in state) {
    swapped.leftPage = state.rightPage;
    swapped.rightPage = state.leftPage;
  }
  if ('leftScrollTop' in state || 'rightScrollTop' in state) {
    swapped.leftScrollTop = state.rightScrollTop;
    swapped.rightScrollTop = state.leftScrollTop;
  }
  if ('leftScale' in state || 'rightScale' in state) {
    swapped.leftScale = state.rightScale;
    swapped.rightScale = state.leftScale;
  }
  if (typeof state.offset === 'number') {
    swapped.offset = -state.offset;
  }
  return swapped;
}

function parseJsonSafe(str, fallback) {
  try {
    const parsed = JSON.parse(str);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function formatPairRow(row) {
  return {
    id: row.id,
    leftPath: row.left_path,
    rightPath: row.right_path,
    title: row.title || '',
    state: parseJsonSafe(row.state_json, {}),
    updatedAt: row.updated_at,
  };
}

function sanitizeSessionData(raw, existing = {}) {
  const next = { ...existing };
  if ('pairId' in raw) next.pairId = validUuid(raw.pairId) ? raw.pairId : null;
  if ('leftPath' in raw) next.leftPath = typeof raw.leftPath === 'string' && raw.leftPath.length <= 2000 ? raw.leftPath : null;
  if ('rightPath' in raw) next.rightPath = typeof raw.rightPath === 'string' && raw.rightPath.length <= 2000 ? raw.rightPath : null;
  if ('activePane' in raw && (raw.activePane === 0 || raw.activePane === 1)) next.activePane = raw.activePane;
  if ('interactionMode' in raw && (raw.interactionMode === 'select' || raw.interactionMode === 'hand')) {
    next.interactionMode = raw.interactionMode;
  }
  if (raw.state && typeof raw.state === 'object') {
    next.state = sanitizePairState(raw.state, next.state || {});
  }
  return next;
}

function sanitizePreferences(raw, existing = {}) {
  const next = { ...existing };
  if (raw.theme === 'light' || raw.theme === 'warm' || raw.theme === 'dark') next.theme = raw.theme;
  if (typeof raw.pdfDarkFilter === 'boolean') next.pdfDarkFilter = raw.pdfDarkFilter;
  if (typeof raw.sidebarOpen === 'boolean') next.sidebarOpen = raw.sidebarOpen;
  return next;
}

function readEpochInTx(conn) {
  const row = conn.prepare("SELECT value FROM app_state WHERE key='session_epoch'").get();
  const n = row ? Number.parseInt(row.value, 10) : 0;
  return Number.isFinite(n) ? n : 0;
}

function bumpEpochInTx(conn) {
  const next = readEpochInTx(conn) + 1;
  conn.prepare("INSERT INTO app_state(key,value) VALUES('session_epoch',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(String(next));
  return next;
}

function readSessionInTx(conn) {
  const row = conn.prepare("SELECT value FROM app_state WHERE key='last_session'").get();
  return row ? parseJsonSafe(row.value, {}) : {};
}

function writeSessionInTx(conn, session) {
  conn.prepare("INSERT INTO app_state(key,value) VALUES('last_session',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(JSON.stringify(session));
}

export function createPairsStore(root) {
  async function listPairs(allPdfPaths) {
    const conn = await getDatabase(root);
    const existingSet = new Set(allPdfPaths);
    const rows = conn.prepare('SELECT id, left_path, right_path, title, state_json, updated_at FROM pairs ORDER BY updated_at DESC').all();
    const pairs = [];
    const pairedPaths = new Set();
    for (const row of rows) {
      if (existingSet.has(row.left_path) && existingSet.has(row.right_path)) {
        pairedPaths.add(row.left_path);
        pairedPaths.add(row.right_path);
        pairs.push(formatPairRow(row));
      }
    }
    const unpaired = allPdfPaths.filter(path => !pairedPaths.has(path));
    const suggestions = computePairSuggestions(unpaired);
    return { pairs, suggestions };
  }

  async function createPair({ leftPath, rightPath, title = '', existingPathsSet }) {
    if (!leftPath || !rightPath || leftPath === rightPath) {
      throw fail('请选择两份不同的 PDF 文档进行配对');
    }
    if (existingPathsSet && (!existingPathsSet.has(leftPath) || !existingPathsSet.has(rightPath))) {
      throw fail('待配对的文档不存在，请刷新目录后重试', 404);
    }
    const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 200) : '';
    const conn = await getDatabase(root);
    conn.exec('BEGIN IMMEDIATE');
    try {
      const conflicts = conn.prepare('SELECT id, left_path, right_path FROM pairs WHERE left_path IN (?,?) OR right_path IN (?,?)')
        .all(leftPath, rightPath, leftPath, rightPath);
      const removedIds = new Set();
      for (const conflict of conflicts) {
        const bothExist = !existingPathsSet || (existingPathsSet.has(conflict.left_path) && existingPathsSet.has(conflict.right_path));
        if (bothExist) {
          throw fail('其中一份文档已与其他文档配对，请先解除原配对', 409);
        }
        conn.prepare('DELETE FROM pair_members WHERE pair_id=?').run(conflict.id);
        conn.prepare('DELETE FROM pairs WHERE id=?').run(conflict.id);
        removedIds.add(conflict.id);
      }

      if (removedIds.size > 0) {
        const session = readSessionInTx(conn);
        if (session.pairId && removedIds.has(session.pairId)) {
          session.pairId = null;
          writeSessionInTx(conn, session);
        }
      }

      const id = randomUUID();
      const now = Date.now();
      conn.prepare('INSERT INTO pairs(id, left_path, right_path, title, state_json, updated_at) VALUES(?,?,?,?,?,?)')
        .run(id, leftPath, rightPath, cleanTitle, '{}', now);
      conn.prepare('INSERT INTO pair_members(path, pair_id) VALUES(?,?)').run(leftPath, id);
      conn.prepare('INSERT INTO pair_members(path, pair_id) VALUES(?,?)').run(rightPath, id);
      const row = conn.prepare('SELECT id, left_path, right_path, title, state_json, updated_at FROM pairs WHERE id=?').get(id);
      conn.exec('COMMIT');
      return formatPairRow(row);
    } catch (error) {
      conn.exec('ROLLBACK');
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE' || error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || error.message?.includes('UNIQUE')) {
        throw fail('其中一份文档已与其他文档配对，请先解除原配对', 409);
      }
      throw error;
    }
  }

  async function updatePair({ id, title, swap, state }) {
    if (!validUuid(id)) throw fail('配对编号无效');
    const conn = await getDatabase(root);
    conn.exec('BEGIN IMMEDIATE');
    try {
      const row = conn.prepare('SELECT id, left_path, right_path, title, state_json, updated_at FROM pairs WHERE id=?').get(id);
      if (!row) throw fail('找不到该对读组合', 404);

      let leftPath = row.left_path;
      let rightPath = row.right_path;
      let nextTitle = row.title;
      let nextState = parseJsonSafe(row.state_json, {});

      if (typeof title === 'string') {
        nextTitle = title.trim().slice(0, 200);
      }
      if (swap === true) {
        const oldLeft = leftPath;
        const oldRight = rightPath;
        leftPath = oldRight;
        rightPath = oldLeft;
        nextState = swapPairStateFields(nextState);
        conn.prepare('UPDATE pairs SET left_path=?, right_path=? WHERE id=?')
          .run(`__swap_l_${id}`, `__swap_r_${id}`, id);

        // 同步互换 last_session，确保刷新后一致性
        const session = readSessionInTx(conn);
        if (session.pairId === id || (session.leftPath === oldLeft && session.rightPath === oldRight)) {
          session.leftPath = leftPath;
          session.rightPath = rightPath;
          session.state = swapPairStateFields(session.state || {});
          writeSessionInTx(conn, session);
        }
      }
      if (state && typeof state === 'object') {
        nextState = sanitizePairState(state, nextState);
      }

      const now = Date.now();
      conn.prepare('UPDATE pairs SET left_path=?, right_path=?, title=?, state_json=?, updated_at=? WHERE id=?')
        .run(leftPath, rightPath, nextTitle, JSON.stringify(nextState), now, id);
      const sessionEpoch = swap === true ? bumpEpochInTx(conn) : readEpochInTx(conn);
      const updated = conn.prepare('SELECT id, left_path, right_path, title, state_json, updated_at FROM pairs WHERE id=?').get(id);
      conn.exec('COMMIT');
      return { ...formatPairRow(updated), sessionEpoch };
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  async function deletePair(id) {
    if (!validUuid(id)) throw fail('配对编号无效');
    const conn = await getDatabase(root);
    conn.exec('BEGIN IMMEDIATE');
    try {
      conn.prepare('DELETE FROM pair_members WHERE pair_id=?').run(id);
      const result = conn.prepare('DELETE FROM pairs WHERE id=?').run(id);
      if (result.changes === 0) throw fail('找不到该对读组合', 404);
      const session = readSessionInTx(conn);
      if (session.pairId === id) {
        session.pairId = null;
        writeSessionInTx(conn, session);
      }
      const sessionEpoch = bumpEpochInTx(conn);
      conn.exec('COMMIT');
      return { deleted: id, sessionEpoch };
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  function updateSessionPathInTx(conn, mapFn) {
    const session = readSessionInTx(conn);
    let changed = false;
    for (const key of ['leftPath', 'rightPath']) {
      if (typeof session[key] === 'string') {
        const next = mapFn(session[key]);
        if (next !== session[key]) {
          session[key] = next;
          changed = true;
        }
      }
    }
    if (changed) writeSessionInTx(conn, session);
  }

  async function onFileMoved(oldPath, newPath) {
    if (!oldPath || !newPath || oldPath === newPath) return;
    const conn = await getDatabase(root);
    conn.exec('BEGIN IMMEDIATE');
    try {
      const affected = conn.prepare('SELECT id, left_path, right_path FROM pairs WHERE left_path=? OR right_path=?').all(oldPath, oldPath);
      if (affected.length) {
        const existingAtTarget = conn.prepare('SELECT pair_id FROM pair_members WHERE path=?').get(newPath);
        if (existingAtTarget && !affected.some(a => a.id === existingAtTarget.pair_id)) {
          throw fail('目标路径已关联其他配对，无法覆盖', 409);
        }
        conn.prepare('UPDATE pairs SET left_path=?, updated_at=? WHERE left_path=?').run(newPath, Date.now(), oldPath);
        conn.prepare('UPDATE pairs SET right_path=?, updated_at=? WHERE right_path=?').run(newPath, Date.now(), oldPath);
        conn.prepare('UPDATE pair_members SET path=? WHERE path=?').run(newPath, oldPath);
      }
      updateSessionPathInTx(conn, value => (value === oldPath ? newPath : value));
      const sessionEpoch = bumpEpochInTx(conn);
      conn.exec('COMMIT');
      return { sessionEpoch };
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  async function onFolderRenamed(oldPrefix, newPrefix) {
    if (!oldPrefix || !newPrefix || oldPrefix === newPrefix) return;
    const fromPrefix = `${oldPrefix}/`;
    const toPrefix = `${newPrefix}/`;
    const replacePrefix = value => (value.startsWith(fromPrefix) ? toPrefix + value.slice(fromPrefix.length) : value);
    const conn = await getDatabase(root);
    conn.exec('BEGIN IMMEDIATE');
    try {
      const rows = conn.prepare('SELECT id, left_path, right_path FROM pairs').all();
      const upd = conn.prepare('UPDATE pairs SET left_path=?, right_path=?, updated_at=? WHERE id=?');
      const delMembers = conn.prepare('DELETE FROM pair_members WHERE pair_id=?');
      const insMember = conn.prepare('INSERT INTO pair_members(path, pair_id) VALUES(?,?)');
      for (const row of rows) {
        const nl = replacePrefix(row.left_path);
        const nr = replacePrefix(row.right_path);
        if (nl !== row.left_path || nr !== row.right_path) {
          upd.run(nl, nr, Date.now(), row.id);
          delMembers.run(row.id);
          insMember.run(nl, row.id);
          insMember.run(nr, row.id);
        }
      }
      updateSessionPathInTx(conn, replacePrefix);
      const sessionEpoch = bumpEpochInTx(conn);
      conn.exec('COMMIT');
      return { sessionEpoch };
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  async function onPathDeleted(targetPath, isDir) {
    const conn = await getDatabase(root);
    conn.exec('BEGIN IMMEDIATE');
    try {
      const match = p => (isDir ? p.startsWith(`${targetPath}/`) : p === targetPath);
      const rows = conn.prepare('SELECT id, left_path, right_path FROM pairs').all();
      const removedPairIds = new Set();
      const del = conn.prepare('DELETE FROM pairs WHERE id=?');
      const delMembers = conn.prepare('DELETE FROM pair_members WHERE pair_id=?');
      for (const row of rows) {
        if (match(row.left_path) || match(row.right_path)) {
          delMembers.run(row.id);
          del.run(row.id);
          removedPairIds.add(row.id);
        }
      }
      const session = readSessionInTx(conn);
      let changed = false;
      if (session.pairId && removedPairIds.has(session.pairId)) {
        session.pairId = null;
        changed = true;
      }
      if (typeof session.leftPath === 'string' && match(session.leftPath)) {
        session.leftPath = null;
        changed = true;
      }
      if (typeof session.rightPath === 'string' && match(session.rightPath)) {
        session.rightPath = null;
        changed = true;
      }
      if (changed) writeSessionInTx(conn, session);
      const sessionEpoch = bumpEpochInTx(conn);
      conn.exec('COMMIT');
      return { removedPairs: removedPairIds.size, sessionEpoch };
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  async function getSession() {
    const conn = await getDatabase(root);
    const session = readSessionInTx(conn);
    const sessionEpoch = readEpochInTx(conn);
    const prefRow = conn.prepare("SELECT value FROM app_state WHERE key='preferences'").get();
    return {
      session,
      sessionEpoch,
      preferences: prefRow
        ? parseJsonSafe(prefRow.value, { theme: 'light', pdfDarkFilter: false, sidebarOpen: true })
        : { theme: 'light', pdfDarkFilter: false, sidebarOpen: true },
    };
  }

  async function saveSession(patch) {
    const conn = await getDatabase(root);
    conn.exec('BEGIN IMMEDIATE');
    try {
      let currentSession = readSessionInTx(conn);
      const currentEpoch = readEpochInTx(conn);
      const prefRow = conn.prepare("SELECT value FROM app_state WHERE key='preferences'").get();
      let currentPrefs = prefRow
        ? parseJsonSafe(prefRow.value, { theme: 'light', pdfDarkFilter: false, sidebarOpen: true })
        : { theme: 'light', pdfDarkFilter: false, sidebarOpen: true };

      const hasSessionOrPairWrite = Boolean(patch?.session || patch?.pairState);
      const staleByEpoch = hasSessionOrPairWrite && (
        typeof patch?.expectedEpoch === 'number'
          ? patch.expectedEpoch !== currentEpoch
          : currentEpoch > 0
      );

      if (!staleByEpoch && patch?.session && typeof patch.session === 'object') {
        const candidate = sanitizeSessionData(patch.session, currentSession);
        let staleByPairSwap = false;
        if (candidate.pairId) {
          const p = conn.prepare('SELECT left_path, right_path FROM pairs WHERE id=?').get(candidate.pairId);
          if (!p) {
            candidate.pairId = null;
          } else if (p.left_path !== candidate.leftPath || p.right_path !== candidate.rightPath) {
            // 配对刚刚被互换或修改，丢弃在途的旧方向会话快照，避免覆盖新会话
            staleByPairSwap = true;
          }
        }
        if (!staleByPairSwap) {
          currentSession = candidate;
          writeSessionInTx(conn, currentSession);
        }
      }

      if (!staleByEpoch && patch?.pairState && validUuid(patch.pairState.id) && patch.pairState.state && typeof patch.pairState.state === 'object') {
        const pairRow = conn.prepare('SELECT left_path, right_path, state_json FROM pairs WHERE id=?').get(patch.pairState.id);
        const pathMatches = pairRow &&
          patch.pairState.leftPath === pairRow.left_path &&
          patch.pairState.rightPath === pairRow.right_path;
        if (pathMatches) {
          const merged = sanitizePairState(patch.pairState.state, parseJsonSafe(pairRow.state_json, {}));
          conn.prepare('UPDATE pairs SET state_json=?, updated_at=? WHERE id=?')
            .run(JSON.stringify(merged), Date.now(), patch.pairState.id);
        }
      }

      if (patch?.preferences && typeof patch.preferences === 'object') {
        currentPrefs = sanitizePreferences(patch.preferences, currentPrefs);
        conn.prepare("INSERT INTO app_state(key,value) VALUES('preferences',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
          .run(JSON.stringify(currentPrefs));
      }
      conn.exec('COMMIT');
      return { session: currentSession, preferences: currentPrefs, sessionEpoch: currentEpoch };
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    listPairs,
    createPair,
    updatePair,
    deletePair,
    onFileMoved,
    onFolderRenamed,
    onPathDeleted,
    getSession,
    saveSession,
  };
}
