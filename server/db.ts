import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import Database from 'better-sqlite3';

export const DATA_DIR = path.resolve(
  process.env.VRM_DATA_DIR || path.join(process.cwd(), 'data')
);
export const PDF_DIR = path.join(DATA_DIR, 'original_pdfs');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const DB_PATH = path.join(DATA_DIR, 'village_records.db');

for (const dir of [DATA_DIR, PDF_DIR, BACKUP_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

export const DEFAULT_DISTRICTS: Record<string, string[]> = {
  Sahiwal: ['Sahiwal', 'Chichawatni'],
  Pakpattan: ['Arifwala'],
  Okara: ['Okara'],
  Khanewal: ['Mian Channu'],
  Faisalabad: ['Tandlianwala'],
};

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!dbInstance) {
    dbInstance = new Database(DB_PATH);
    dbInstance.pragma('foreign_keys = ON');
    dbInstance.pragma('journal_mode = WAL');
  }
  return dbInstance;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const dk = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${dk.toString('hex')}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const [, salt, digestHex] = parts;
    const dk = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
    const storedBuf = Buffer.from(digestHex, 'hex');
    if (dk.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(dk, storedBuf);
  } catch {
    return false;
  }
}

export function initDb(): void {
  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'operator',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      district TEXT NOT NULL,
      tehsil TEXT NOT NULL,
      village TEXT NOT NULL DEFAULT '',
      UNIQUE(district, tehsil, village)
    );

    CREATE TABLE IF NOT EXISTS bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      district TEXT NOT NULL,
      tehsil TEXT NOT NULL,
      village TEXT NOT NULL,
      year INTEGER,
      season TEXT,
      khata TEXT,
      owner TEXT,
      father TEXT,
      psid TEXT UNIQUE NOT NULL,
      issue_date TEXT,
      due_date TEXT,
      amount_before REAL,
      amount_after REAL,
      area TEXT,
      bill_number TEXT,
      payment_status TEXT NOT NULL DEFAULT 'Unverified',
      payment_date TEXT DEFAULT '',
      payment_method TEXT DEFAULT '',
      verification_note TEXT DEFAULT '',
      verified_at TEXT DEFAULT '',
      source_pdf TEXT DEFAULT '',
      source_page INTEGER,
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sha256 TEXT UNIQUE NOT NULL,
      filename TEXT NOT NULL,
      district TEXT NOT NULL,
      tehsil TEXT NOT NULL,
      village TEXT NOT NULL,
      imported_by TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      pages INTEGER NOT NULL,
      added INTEGER NOT NULL,
      duplicates INTEGER NOT NULL,
      errors INTEGER NOT NULL,
      error_details TEXT DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bills_scope ON bills(district, tehsil, village, year, season);
    CREATE INDEX IF NOT EXISTS idx_bills_khata ON bills(khata);
    CREATE INDEX IF NOT EXISTS idx_bills_status ON bills(payment_status);
  `);

  const now = new Date().toISOString().slice(0, 19);
  const mig = db.prepare('SELECT 1 FROM schema_migrations WHERE version = 1').get();
  if (!mig) {
    db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES(1, ?)').run(now);
  }

  const insertLoc = db.prepare(
    "INSERT OR IGNORE INTO locations(district, tehsil, village) VALUES(?, ?, '')"
  );
  for (const [d, tehsils] of Object.entries(DEFAULT_DISTRICTS)) {
    for (const t of tehsils) {
      insertLoc.run(d, t);
    }
  }

  // If ADMIN_PASSWORD env var is configured, ensure built-in admin exists/synced
  const envAdminPass = (process.env.ADMIN_PASSWORD || '').trim();
  if (envAdminPass) {
    const existingAdmin = db
      .prepare("SELECT id FROM users WHERE username = 'admin'")
      .get() as { id: number } | undefined;
    if (!existingAdmin) {
      db.prepare(
        'INSERT INTO users(username, full_name, password_hash, role, is_active, created_at) VALUES(?,?,?,?,1,?)'
      ).run('admin', 'System Administrator', hashPassword(envAdminPass), 'admin', now);
    }
  }

  const defaultSettings: Record<string, string> = {
    eabiana_api_url: '',
    eabiana_api_key: '',
    eabiana_api_timeout: '12',
  };
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)');
  for (const [k, v] of Object.entries(defaultSettings)) {
    insertSetting.run(k, v);
  }
}

export function needsAdminSetup(): boolean {
  const envAdminPass = (process.env.ADMIN_PASSWORD || '').trim();
  if (envAdminPass) return false;
  const db = getDb();
  const row = db
    .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin' AND is_active = 1")
    .get() as { cnt: number };
  return row.cnt === 0;
}

export function getSetting(key: string, fallback = ''): string {
  const row = getDb()
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row ? row.value : fallback;
}

export async function createBackupFile(prefix = 'VillageRecordWeb'): Promise<string> {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '_')
    .slice(0, 15);
  const dest = path.join(BACKUP_DIR, `${prefix}_${stamp}.db`);
  await getDb().backup(dest);

  const files = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((f) => ({
      name: f,
      full: path.join(BACKUP_DIR, f),
      mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);

  for (const old of files.slice(20)) {
    try {
      fs.unlinkSync(old.full);
    } catch {
      // ignore cleanup error
    }
  }
  return dest;
}

export async function restoreDatabaseFromFile(candidatePath: string): Promise<void> {
  const testDb = new Database(candidatePath, { readonly: true });
  let tables: Set<string>;
  try {
    const rows = testDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all() as { name: string }[];
    tables = new Set(rows.map((r) => r.name));
  } finally {
    testDb.close();
  }

  for (const required of ['bills', 'users', 'locations']) {
    if (!tables.has(required)) {
      throw new Error('Invalid database backup: required tables missing');
    }
  }

  await createBackupFile('PreRestore');

  // Close live handle cleanly before replacing DB file
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }

  const src = new Database(candidatePath, { readonly: true });
  try {
    await src.backup(DB_PATH);
  } finally {
    src.close();
  }

  // Reopen & run migrations if needed
  initDb();
}
