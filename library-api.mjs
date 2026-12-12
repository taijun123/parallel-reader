import { createMarksStore } from './marks-api.mjs';
import { createPairsStore } from './pairs-api.mjs';
import { mkdir, readdir, lstat, link, unlink, rename, rm, open } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const send = (res, data, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
};

const isInternalName = name => /^\.(?:import-|pr-deleting-)/.test(name) || /^\.parallel-reader\.sqlite/.test(name);
const isManagedPdfName = name => /\.pdf$/i.test(name) && !isInternalName(name);

function parts(value = '') {
  if (typeof value !== 'string' || value.length > 2000) throw fail('路径无效');
  const segments = value ? value.split('/') : [];
  for (const s of segments) {
    if (!s || s === '.' || s === '..' || /[<>:"\\|?*\x00-\x1f]/.test(s) || /[ .]$/.test(s) ||
        /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s)) {
      throw fail('文件夹或文件名称无效');
    }
  }
  return segments;
}

async function jsonBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 32768) throw fail('请求过大', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw fail('请求格式无效');
  }
}

function collectPdfPaths(nodes, out = []) {
  for (const node of nodes) {
    if (node.type === 'pdf') out.push(node.path);
    else if (node.type === 'folder' && node.children) collectPdfPaths(node.children, out);
  }
  return out;
}

export function createLibraryApi(directory) {
  const root = resolve(directory);
  const marks = createMarksStore(root);
  const pairs = createPairsStore(root);
  let queue = Promise.resolve();

  async function checked(value = '', directoryOnly = false) {
    const segments = parts(value);
    let path = root;
    for (const s of ['', ...segments]) {
      if (s) path = join(path, s);
      const info = await lstat(path);
      if (info.isSymbolicLink()) throw fail('不支持链接目录或文件', 403);
      if ((path !== join(root, ...segments) || directoryOnly) && !info.isDirectory()) throw fail('文件夹不存在', 404);
    }
    return path;
  }

  async function inspectDirectoryForDelete(dirPath) {
    for (const entry of await readdir(dirPath, { withFileTypes: true })) {
      const full = join(dirPath, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) throw fail('不支持删除包含符号链接的目录', 403);
      if (info.isDirectory()) {
        await inspectDirectoryForDelete(full);
      } else if (!isManagedPdfName(entry.name)) {
        throw fail('该文件夹内包含非 PDF 文件，为保护数据安全，请先在磁盘中清理后再删除', 409);
      }
    }
  }

  async function tree(relative = '') {
    const path = await checked(relative, true);
    const result = [];
    for (const item of await readdir(path, { withFileTypes: true })) {
      if (item.isSymbolicLink() || isInternalName(item.name)) continue;
      try { parts(item.name); } catch { continue; }
      const p = relative ? `${relative}/${item.name}` : item.name;
      if (item.isDirectory()) result.push({ name: item.name, path: p, type: 'folder', children: await tree(p) });
      else if (item.isFile() && isManagedPdfName(item.name)) result.push({ name: item.name, path: p, type: 'pdf' });
    }
    return result.sort((a, b) => (a.type === b.type ? 0 : a.type === 'folder' ? -1 : 1) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  }

  function enqueue(operation) {
    const pending = queue.then(operation);
    queue = pending.catch(() => {});
    return pending;
  }

  return async function libraryApi(req, res, url) {
    if (!url.pathname.startsWith('/api/')) return false;
    try {
      const expected = `http://${req.headers.host}`;
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host || '') ||
          (req.headers.origin && req.headers.origin !== expected) ||
          ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
        throw fail('请求来源无效', 403);
      }
      await mkdir(root, { recursive: true });

      if (url.pathname === '/api/marks') {
        send(res, await marks(req));
      } else if (req.method === 'GET' && url.pathname === '/api/library') {
        await queue;
        send(res, { entries: await tree() });
      } else if (req.method === 'GET' && url.pathname === '/api/pairs') {
        await queue;
        const pdfs = collectPdfPaths(await tree());
        send(res, await pairs.listPairs(pdfs));
      } else if (req.method === 'POST' && url.pathname === '/api/pairs') {
        const body = await jsonBody(req);
        const created = await enqueue(async () => {
          const leftPath = typeof body.leftPath === 'string' ? body.leftPath : '';
          const rightPath = typeof body.rightPath === 'string' ? body.rightPath : '';
          if (parts(leftPath).length < 1 || parts(rightPath).length < 1 || !isManagedPdfName(leftPath) || !isManagedPdfName(rightPath)) {
            throw fail('请选择两份有效的 PDF 文档');
          }
          await checked(leftPath);
          await checked(rightPath);
          const pdfs = new Set(collectPdfPaths(await tree()));
          return pairs.createPair({ leftPath, rightPath, title: body.title || '', existingPathsSet: pdfs });
        });
        send(res, created, 201);
      } else if (req.method === 'PATCH' && url.pathname === '/api/pairs') {
        const body = await jsonBody(req);
        const updated = await enqueue(() => pairs.updatePair(body));
        send(res, updated, 200);
      } else if (req.method === 'DELETE' && url.pathname === '/api/pairs') {
        const id = url.searchParams.get('id') || '';
        const deleted = await enqueue(() => pairs.deletePair(id));
        send(res, deleted, 200);
      } else if (req.method === 'GET' && url.pathname === '/api/session') {
        await queue;
        send(res, await pairs.getSession());
      } else if (req.method === 'POST' && url.pathname === '/api/session') {
        const body = await jsonBody(req);
        const saved = await enqueue(() => pairs.saveSession(body));
        send(res, saved, 200);
      } else if (req.method === 'GET' && url.pathname === '/api/pdf') {
        const value = url.searchParams.get('path');
        if (!value || !isManagedPdfName(value)) throw fail('请选择 PDF');
        const path = await checked(value);
        const info = await lstat(path);
        if (!info.isFile()) throw fail('文件不存在', 404);
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': info.size,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        });
        createReadStream(path).on('error', () => res.destroy()).pipe(res);
      } else if (req.method === 'POST') {
        const result = await enqueue(async () => {
          if (url.pathname === '/api/folders') {
            const { parent = '', name } = await jsonBody(req);
            if (parts(name).length !== 1 || isInternalName(name)) throw fail('请输入有效的文件夹名称');
            const parentPath = await checked(parent, true);
            await mkdir(join(parentPath, name));
            return { path: parent ? `${parent}/${name}` : name };
          }

          if (url.pathname === '/api/move') {
            const { path, folder = '' } = await jsonBody(req);
            if (typeof path !== 'string' || !isManagedPdfName(path)) throw fail('请选择 PDF');
            const source = await checked(path);
            const targetDir = await checked(folder, true);
            if (!(await lstat(source)).isFile()) throw fail('文件不存在', 404);
            const name = parts(path).at(-1);
            const target = join(targetDir, name);
            const nextPath = folder ? `${folder}/${name}` : name;
            let sessionEpoch;
            if (source !== target) {
              const staging = join(dirname(source), `.pr-deleting-${randomUUID()}`);
              await link(source, target);
              try {
                await rename(source, staging);
              } catch (stageErr) {
                await unlink(target).catch(() => {});
                throw stageErr;
              }
              try {
                ({ sessionEpoch } = await pairs.onFileMoved(path, nextPath));
              } catch (dbErr) {
                await rename(staging, source).catch(() => {});
                await unlink(target).catch(() => {});
                throw dbErr;
              }
              await unlink(staging).catch(() => {});
            }
            return { path: nextPath, ...(typeof sessionEpoch === 'number' ? { sessionEpoch } : {}) };
          }

          if (url.pathname === '/api/rename') {
            const { path, newName } = await jsonBody(req);
            const segs = parts(path);
            if (!segs.length) throw fail('请选择要重命名的项目');
            const source = await checked(path);
            const info = await lstat(source);
            const isDir = info.isDirectory();
            const isFile = info.isFile();
            if (!isDir && !isFile) throw fail('项目不存在', 404);
            if (isFile && !isManagedPdfName(segs.at(-1))) throw fail('仅支持重命名受管理的 PDF 文件', 403);

            let targetName = typeof newName === 'string' ? newName.trim() : '';
            if (isFile && targetName && !/\.pdf$/i.test(targetName)) targetName += '.pdf';
            if (parts(targetName).length !== 1 || isInternalName(targetName)) throw fail('请输入有效名称');
            const parentRel = segs.slice(0, -1).join('/');
            const nextPath = parentRel ? `${parentRel}/${targetName}` : targetName;
            const target = join(dirname(source), targetName);
            if (source === target) return { oldPath: path, path: nextPath, type: isDir ? 'folder' : 'pdf' };

            const siblings = await readdir(dirname(source));
            const exactOther = siblings.includes(targetName);
            const caseOther = siblings.find(n => n !== segs.at(-1) && n.toLowerCase() === targetName.toLowerCase());
            if (exactOther || caseOther) {
              throw fail('目标文件夹中已有同名文件或文件夹，请更换名称或位置', 409);
            }
            const caseOnlyRename = process.platform === 'win32' && source.toLowerCase() === target.toLowerCase();

            let moveRes;
            if (isFile) {
              if (caseOnlyRename) {
                await rename(source, target);
                try { moveRes = await pairs.onFileMoved(path, nextPath); }
                catch (dbErr) { await rename(target, source).catch(() => {}); throw dbErr; }
              } else {
                const staging = join(dirname(source), `.pr-deleting-${randomUUID()}`);
                await link(source, target);
                try {
                  await rename(source, staging);
                } catch (stageErr) {
                  await unlink(target).catch(() => {});
                  throw stageErr;
                }
                try {
                  moveRes = await pairs.onFileMoved(path, nextPath);
                } catch (dbErr) {
                  await rename(staging, source).catch(() => {});
                  await unlink(target).catch(() => {});
                  throw dbErr;
                }
                await unlink(staging).catch(() => {});
              }
            } else {
              await rename(source, target);
              try { moveRes = await pairs.onFolderRenamed(path, nextPath); }
              catch (dbErr) { await rename(target, source).catch(() => {}); throw dbErr; }
            }
            return { oldPath: path, path: nextPath, type: isDir ? 'folder' : 'pdf', ...(typeof moveRes?.sessionEpoch === 'number' ? { sessionEpoch: moveRes.sessionEpoch } : {}) };
          }

          if (url.pathname === '/api/delete') {
            const { path } = await jsonBody(req);
            const segs = parts(path);
            if (!segs.length) throw fail('不能删除文档根目录');
            const target = await checked(path);
            const info = await lstat(target);
            const isDir = info.isDirectory();
            if (!isDir) {
              if (!info.isFile() || !isManagedPdfName(segs.at(-1))) throw fail('仅支持删除受管理的 PDF 文档', 403);
            } else {
              await inspectDirectoryForDelete(target);
            }

            const staging = join(dirname(target), `.pr-deleting-${randomUUID()}`);
            await rename(target, staging);
            let removedPairs = 0;
            let sessionEpoch;
            try {
              ({ removedPairs, sessionEpoch } = await pairs.onPathDeleted(path, isDir));
            } catch (dbErr) {
              await rename(staging, target).catch(() => {});
              throw dbErr;
            }
            await rm(staging, { recursive: isDir, force: true, maxRetries: 3, retryDelay: 80 }).catch(() => {});
            return { deleted: path, removedPairs, ...(typeof sessionEpoch === 'number' ? { sessionEpoch } : {}) };
          }

          if (url.pathname === '/api/import') {
            const folder = url.searchParams.get('folder') || '';
            const name = url.searchParams.get('name');
            if (!name || parts(name).length !== 1 || !isManagedPdfName(name)) throw fail('请选择有效的 PDF 文件');
            const targetDir = await checked(folder, true);
            const temp = join(targetDir, `.import-${randomUUID()}`);
            let size = 0;
            const limit = new Transform({
              transform(chunk, _, cb) {
                size += chunk.length;
                cb(size > 500 * 1024 * 1024 ? fail('单个 PDF 最大支持 500 MB', 413) : null, chunk);
              },
            });
            try {
              await pipeline(req, limit, createWriteStream(temp, { flags: 'wx' }));
              const file = await open(temp, 'r');
              const header = Buffer.alloc(1024);
              let bytesRead;
              try { ({ bytesRead } = await file.read(header, 0, 1024, 0)); } finally { await file.close(); }
              if (!header.subarray(0, bytesRead).includes(Buffer.from('%PDF-'))) throw fail('文件无法识别为 PDF');
              await link(temp, join(targetDir, name));
              return { path: folder ? `${folder}/${name}` : name };
            } finally {
              await unlink(temp).catch(() => {});
            }
          }
          throw fail('接口不存在', 404);
        });
        const statusCode = url.pathname === '/api/move' || url.pathname === '/api/rename' || url.pathname === '/api/delete' ? 200 : 201;
        send(res, result, statusCode);
      } else {
        throw fail('接口不存在', 404);
      }
    } catch (error) {
      if (res.headersSent || res.destroyed) return true;
      const code = error.code === 'EEXIST' ? 409 : error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 404 : error.status || 500;
      send(res, {
        error: error.code === 'EEXIST'
          ? '目标文件夹中已有同名文件或文件夹，请更换名称或位置'
          : code === 404
            ? '文件或文件夹不存在，请刷新目录'
            : code === 500
              ? '本地文件操作失败，请检查目录权限和磁盘空间'
              : error.message,
      }, code);
    }
    return true;
  };
}
