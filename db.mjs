import { DatabaseSync } from 'node:sqlite';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const connections = new Map();

export async function getDatabase(directory) {
  const root = resolve(directory);
  const cached = connections.get(root);
  if (cached) return cached;

  const dbPath = join(root, '.parallel-reader.sqlite');
  for (const candidate of [root, dbPath, `${dbPath}-journal`, `${dbPath}-wal`, `${dbPath}-shm`]) {
    const info = await lstat(candidate).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (info?.isSymbolicLink()) {
      throw Object.assign(new Error('批注库路径无效'), { status: 403 });
    }
  }

  const existing = connections.get(root);
  if (existing) return existing;

  const connection = new DatabaseSync(dbPath);
  try {
    connection.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS marks (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      INSERT OR IGNORE INTO meta VALUES ('revision', 0);
      CREATE TABLE IF NOT EXISTS pairs (
        id TEXT PRIMARY KEY,
        left_path TEXT NOT NULL UNIQUE,
        right_path TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL DEFAULT '',
        state_json TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pair_members (
        path TEXT PRIMARY KEY,
        pair_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      INSERT OR IGNORE INTO pair_members(path, pair_id)
        SELECT left_path, id FROM pairs;
      INSERT OR IGNORE INTO pair_members(path, pair_id)
        SELECT right_path, id FROM pairs;`);
  } catch (error) {
    connection.close();
    throw error;
  }

  connections.set(root, connection);
  return connection;
}
