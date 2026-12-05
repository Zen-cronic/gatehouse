import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync, openSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const lifetime = 86400;
const digest = (key) => createHash('sha256').update(key).digest('hex');
const flags = '; HttpOnly; SameSite=Strict; Path=/local/; Max-Age=';

export function cookie(req, name) {
  const prefix = name + '=';
  const values = (req.headers.cookie || '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith(prefix));
  return values.length === 1 ? values[0].slice(prefix.length) : undefined;
}
function setCookie(res, name, value, age) {
  const existing = [].concat(res.getHeader('Set-Cookie') || []);
  res.setHeader('Set-Cookie', [...existing, name + '=' + value + flags + age]);
}
export const clearCookie = (res, name) => setCookie(res, name, '', 0);

// Store handles by digest. The cookie name is part of the lookup so a visitor or
// workspace handle can never be substituted for an authenticated session.
export class SessionStore {
  constructor(path) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      closeSync(openSync(path, 'a', 0o600));
    }
    this.db = new DatabaseSync(path);
    this.db.exec(
      'PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL, expires INTEGER NOT NULL)',
    );
    this.read = this.db.prepare('SELECT data FROM sessions WHERE id=? AND name=? AND expires>?');
    this.insert = this.db.prepare('INSERT INTO sessions VALUES (?,?,?,?)');
    this.update = this.db.prepare('UPDATE sessions SET data=? WHERE id=? AND name=? AND expires>?');
    this.remove = this.db.prepare('DELETE FROM sessions WHERE id=? AND name=?');
    this.expired = this.db.prepare('DELETE FROM sessions WHERE expires<=?');
    this.nextSweep = 0;
  }
  get(req, name) {
    const key = cookie(req, name);
    if (!key || !/^[a-zA-Z0-9_-]{43}$/.test(key)) return;
    const id = digest(key);
    const row = this.read.get(id, name, Date.now());
    if (row) return { id, name, data: JSON.parse(row.data) };
  }
  issue(res, name, data) {
    const now = Date.now();
    if (now >= this.nextSweep) {
      this.expired.run(now);
      this.nextSweep = now + 60_000;
    }
    const key = randomBytes(32).toString('base64url');
    const id = digest(key);
    this.insert.run(id, name, JSON.stringify(data), now + lifetime * 1000);
    setCookie(res, name, key, lifetime);
    return { id, name, data };
  }
  save(record) {
    return (
      this.update.run(JSON.stringify(record.data), record.id, record.name, Date.now()).changes === 1
    );
  }
  revoke(record) {
    if (record) this.remove.run(record.id, record.name);
  }
  close() {
    this.db.close();
  }
}
