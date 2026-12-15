import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';

import {
  BACKUP_DIR,
  PDF_DIR,
  createBackupFile,
  getDb,
  getSetting,
  hashPassword,
  initDb,
  needsAdminSetup,
  restoreDatabaseFromFile,
  verifyPassword,
} from './server/db.ts';
import {
  type AuthenticatedRequest,
  createToken,
  requireAdmin,
  requireAuth,
  requireOperator,
  validateSafeExternalUrl,
} from './server/auth.ts';
import {
  extractPdfPages,
  extractSinglePagePdfBytes,
  norm,
  parseBillPageFromGeometry,
} from './server/pdfParser.ts';
import {
  type BillRow,
  buildExcelBuffer,
  buildPdfBuffer,
  parsePortalTable,
} from './server/exporter.ts';

initDb();

const app = express();
app.use(express.json({ limit: '10mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
});

function nowIso(): string {
  return new Date().toISOString().slice(0, 19);
}

function splitCsv(val: unknown): string[] {
  if (!val) return [];
  return String(val)
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

interface FilterOptions {
  districts?: string[];
  tehsils?: string[];
  villages?: string[];
  years?: string[];
  seasons?: string[];
  statuses?: string[];
  khata?: string;
  owner?: string;
  father?: string;
  psid?: string;
  q?: string;
  ids?: number[];
}

function buildBillsWhere(opts: FilterOptions): {
  where: string;
  args: (string | number)[];
} {
  const clauses: string[] = [];
  const args: (string | number)[] = [];

  const addIn = (col: string, vals?: string[]) => {
    const clean = (vals || []).map((v) => v.trim()).filter(Boolean);
    if (clean.length > 0) {
      clauses.push(`${col} IN (${clean.map(() => '?').join(',')})`);
      args.push(...clean);
    }
  };

  if (opts.ids && opts.ids.length > 0) {
    clauses.push(`id IN (${opts.ids.map(() => '?').join(',')})`);
    args.push(...opts.ids);
  }
  addIn('district', opts.districts);
  addIn('tehsil', opts.tehsils);
  addIn('village', opts.villages);
  addIn('CAST(year AS TEXT)', opts.years);
  addIn('season', opts.seasons);
  addIn('payment_status', opts.statuses);

  for (const [col, val] of [
    ['khata', opts.khata],
    ['owner', opts.owner],
    ['father', opts.father],
    ['psid', opts.psid],
  ] as const) {
    if (val && val.trim()) {
      clauses.push(`${col} LIKE ?`);
      args.push(`%${val.trim()}%`);
    }
  }

  if (opts.q && opts.q.trim()) {
    const like = `%${opts.q.trim()}%`;
    clauses.push(
      '(village LIKE ? OR khata LIKE ? OR owner LIKE ? OR father LIKE ? OR psid LIKE ?)'
    );
    args.push(like, like, like, like, like);
  }

  return {
    where: clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '',
    args,
  };
}

// ---------- Health ----------
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', time: nowIso() });
});

// ---------- Auth ----------
app.get('/api/auth/status', (_req, res) => {
  res.json({ needsSetup: needsAdminSetup() });
});

app.post('/api/auth/setup-admin', (req, res) => {
  if (!needsAdminSetup()) {
    res.status(403).json({ detail: 'Admin account is already configured' });
    return;
  }
  const username = norm(req.body?.username || 'admin');
  const fullName = norm(req.body?.full_name || 'System Administrator');
  const password = String(req.body?.password || '');

  if (!username || username.length < 3) {
    res.status(400).json({ detail: 'Username must be at least 3 characters' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ detail: 'Password must be at least 6 characters' });
    return;
  }

  const db = getDb();
  const tx = db.transaction(() => {
    const existing = db
      .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin' AND is_active = 1")
      .get() as { cnt: number };
    if (existing.cnt > 0) {
      throw new Error('ALREADY_CLAIMED');
    }
    const created = nowIso();
    const info = db
      .prepare(
        'INSERT INTO users(username, full_name, password_hash, role, is_active, created_at) VALUES(?,?,?,?,1,?)'
      )
      .run(username, fullName, hashPassword(password), 'admin', created);
    return Number(info.lastInsertRowid);
  });

  try {
    const uid = tx();
    const token = createToken(uid, username, 'admin');
    res.json({
      token,
      user: { id: uid, username, full_name: fullName, role: 'admin' },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'ALREADY_CLAIMED') {
      res.status(403).json({ detail: 'Admin account is already configured' });
      return;
    }
    res.status(400).json({ detail: 'Could not create admin account' });
  }
});

app.post('/api/auth/login', (req, res) => {
  const username = norm(req.body?.username || '');
  const password = String(req.body?.password || '');
  if (!username || !password) {
    res.status(401).json({ detail: 'Invalid username or password' });
    return;
  }

  const db = getDb();
  const u = db
    .prepare('SELECT * FROM users WHERE username = ?')
    .get(username) as
    | {
        id: number;
        username: string;
        full_name: string;
        password_hash: string;
        role: 'admin' | 'operator' | 'viewer';
        is_active: number;
      }
    | undefined;

  // Configured ADMIN_PASSWORD environment override for the built-in admin account
  const envAdminPass = (process.env.ADMIN_PASSWORD || '').trim();
  let valid = false;
  if (u && u.is_active) {
    if (u.username === 'admin' && envAdminPass) {
      const a = Buffer.from(password, 'utf8');
      const b = Buffer.from(envAdminPass, 'utf8');
      valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    } else {
      valid = verifyPassword(password, u.password_hash);
    }
  }

  if (!u || !u.is_active || !valid) {
    res.status(401).json({ detail: 'Invalid username or password' });
    return;
  }

  const token = createToken(u.id, u.username, u.role);
  res.json({
    token,
    user: {
      id: u.id,
      username: u.username,
      full_name: u.full_name,
      role: u.role,
    },
  });
});

app.post('/api/auth/logout', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

// ---------- Locations ----------
app.get('/api/locations', requireAuth, (_req, res) => {
  const db = getDb();
  const locs = db
    .prepare('SELECT * FROM locations ORDER BY district, tehsil, village')
    .all() as { id: number; district: string; tehsil: string; village: string }[];
  const billVillages = db
    .prepare(
      "SELECT DISTINCT district, tehsil, village FROM bills WHERE village <> '' ORDER BY district, tehsil, village"
    )
    .all() as { district: string; tehsil: string; village: string }[];

  const districts: Record<string, string[]> = {};
  for (const l of locs) {
    if (!districts[l.district]) districts[l.district] = [];
    if (l.tehsil && !districts[l.district].includes(l.tehsil)) {
      districts[l.district].push(l.tehsil);
    }
  }
  res.json({ districts, locations: locs, bill_villages: billVillages });
});

app.post('/api/locations', requireOperator, (req, res) => {
  const d = norm(req.body?.district);
  const t = norm(req.body?.tehsil);
  const v = norm(req.body?.village || '');
  if (!d || !t) {
    res.status(400).json({ detail: 'District and Tehsil are required' });
    return;
  }
  getDb()
    .prepare('INSERT OR IGNORE INTO locations(district, tehsil, village) VALUES(?, ?, ?)')
    .run(d, t, v);
  res.json({ ok: true });
});

app.delete('/api/locations/:locId', requireAdmin, (req, res) => {
  const locId = Number(req.params.locId);
  if (!Number.isInteger(locId)) {
    res.status(400).json({ detail: 'Invalid location id' });
    return;
  }
  getDb().prepare('DELETE FROM locations WHERE id = ?').run(locId);
  res.json({ ok: true });
});

// ---------- Bills CRUD & Offline Sync ----------
const ALLOWED_BILL_STATUSES = new Set([
  'Unverified',
  'Paid',
  'Unpaid',
  'Verification Failed',
  'Possible Paid',
]);

function sanitizeBillInput(body: Record<string, unknown>) {
  const status = String(body.payment_status || 'Unverified');
  return {
    district: norm(body.district),
    tehsil: norm(body.tehsil),
    village: norm(body.village),
    year: body.year != null && body.year !== '' ? Number(body.year) : null,
    season: norm(body.season || ''),
    khata: norm(body.khata || ''),
    owner: norm(body.owner || ''),
    father: norm(body.father || ''),
    psid: norm(body.psid),
    issue_date: norm(body.issue_date || ''),
    due_date: norm(body.due_date || ''),
    amount_before:
      body.amount_before != null && body.amount_before !== ''
        ? Number(body.amount_before)
        : null,
    amount_after:
      body.amount_after != null && body.amount_after !== ''
        ? Number(body.amount_after)
        : null,
    area: norm(body.area || ''),
    bill_number: norm(body.bill_number || ''),
    payment_status: ALLOWED_BILL_STATUSES.has(status) ? status : 'Unverified',
    payment_date: norm(body.payment_date || ''),
    payment_method: norm(body.payment_method || ''),
    verification_note: norm(body.verification_note || ''),
  };
}

app.get('/api/bills', requireAuth, (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit || 500), 1), 10000);
  const offset = Math.max(Number(req.query.offset || 0), 0);

  const { where, args } = buildBillsWhere({
    districts: splitCsv(req.query.districts),
    tehsils: splitCsv(req.query.tehsils),
    villages: splitCsv(req.query.villages),
    years: splitCsv(req.query.years),
    seasons: splitCsv(req.query.seasons),
    statuses: splitCsv(req.query.statuses),
    khata: String(req.query.khata || ''),
    owner: String(req.query.owner || ''),
    father: String(req.query.father || ''),
    psid: String(req.query.psid || ''),
    q: String(req.query.q || ''),
  });

  const db = getDb();
  const totalRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM bills ${where}`)
    .get(...args) as { cnt: number };

  const items = db
    .prepare(
      `SELECT * FROM bills ${where} ORDER BY district, tehsil, village, year, season, CAST(khata AS INTEGER), khata, owner LIMIT ? OFFSET ?`
    )
    .all(...args, limit, offset);

  const facets = {
    districts: (
      db
        .prepare("SELECT DISTINCT district FROM bills WHERE district <> '' ORDER BY district")
        .all() as { district: string }[]
    ).map((r) => r.district),
    tehsils: (
      db
        .prepare("SELECT DISTINCT tehsil FROM bills WHERE tehsil <> '' ORDER BY tehsil")
        .all() as { tehsil: string }[]
    ).map((r) => r.tehsil),
    villages: (
      db
        .prepare("SELECT DISTINCT village FROM bills WHERE village <> '' ORDER BY village")
        .all() as { village: string }[]
    ).map((r) => r.village),
    years: (
      db
        .prepare('SELECT DISTINCT year FROM bills WHERE year IS NOT NULL ORDER BY year DESC')
        .all() as { year: number }[]
    ).map((r) => String(r.year)),
    seasons: (
      db
        .prepare("SELECT DISTINCT season FROM bills WHERE season <> '' ORDER BY season")
        .all() as { season: string }[]
    ).map((r) => r.season),
  };

  res.json({ items, total: totalRow.cnt, facets });
});

app.post('/api/bills', requireOperator, (req, res) => {
  const data = sanitizeBillInput(req.body || {});
  if (!data.psid) {
    res.status(400).json({ detail: 'PSID is required' });
    return;
  }
  if (!data.district || !data.tehsil || !data.village) {
    res.status(400).json({ detail: 'District, Tehsil, and Village are required' });
    return;
  }
  const db = getDb();
  if (db.prepare('SELECT id FROM bills WHERE psid = ?').get(data.psid)) {
    res.status(409).json({ detail: 'Duplicate PSID already exists' });
    return;
  }
  const now = nowIso();
  const cols = Object.keys(data);
  const info = db
    .prepare(
      `INSERT INTO bills(${cols.join(',')}, imported_at, updated_at) VALUES(${cols
        .map(() => '?')
        .join(',')}, ?, ?)`
    )
    .run(...Object.values(data), now, now);
  db.prepare('INSERT OR IGNORE INTO locations(district, tehsil, village) VALUES(?, ?, ?)').run(
    data.district,
    data.tehsil,
    data.village
  );
  const item = db.prepare('SELECT * FROM bills WHERE id = ?').get(info.lastInsertRowid);
  res.json({ item });
});

app.put('/api/bills/:billId', requireOperator, (req, res) => {
  const billId = Number(req.params.billId);
  if (!Number.isInteger(billId)) {
    res.status(400).json({ detail: 'Invalid bill ID' });
    return;
  }
  const data = sanitizeBillInput(req.body || {});
  if (!data.psid) {
    res.status(400).json({ detail: 'PSID cannot be blank' });
    return;
  }

  const db = getDb();
  if (!db.prepare('SELECT id FROM bills WHERE id = ?').get(billId)) {
    res.status(404).json({ detail: 'Record not found' });
    return;
  }
  if (db.prepare('SELECT id FROM bills WHERE psid = ? AND id <> ?').get(data.psid, billId)) {
    res.status(409).json({ detail: 'Another record already uses this PSID' });
    return;
  }

  const sets = Object.keys(data)
    .map((k) => `${k} = ?`)
    .join(', ');
  db.prepare(`UPDATE bills SET ${sets}, updated_at = ? WHERE id = ?`).run(
    ...Object.values(data),
    nowIso(),
    billId
  );
  const item = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
  res.json({ item });
});

app.post('/api/bills/bulk-delete', requireOperator, (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
    : [];
  if (ids.length === 0) {
    res.json({ deleted: 0 });
    return;
  }
  const db = getDb();
  const del = db.prepare('DELETE FROM bills WHERE id = ?');
  const tx = db.transaction((list: number[]) => {
    for (const id of list) del.run(id);
  });
  tx(ids);
  res.json({ deleted: ids.length });
});

app.post('/api/bills/sync', requireOperator, (req, res) => {
  const ops = Array.isArray(req.body?.ops) ? req.body.ops : [];
  const db = getDb();
  const now = nowIso();
  let applied = 0;
  const errors: { index: number; error: string }[] = [];

  const tx = db.transaction(() => {
    ops.forEach((op: { action?: string; id?: number; data?: Record<string, unknown> }, idx: number) => {
      try {
        if (op.action === 'delete' && Number.isInteger(Number(op.id))) {
          db.prepare('DELETE FROM bills WHERE id = ?').run(Number(op.id));
          applied++;
        } else if (op.action === 'update' && Number.isInteger(Number(op.id)) && op.data) {
          const clean = sanitizeBillInput(op.data);
          if (!clean.psid) throw new Error('PSID required');
          const sets = Object.keys(clean)
            .map((k) => `${k} = ?`)
            .join(', ');
          db.prepare(`UPDATE bills SET ${sets}, updated_at = ? WHERE id = ?`).run(
            ...Object.values(clean),
            now,
            Number(op.id)
          );
          applied++;
        } else if (op.action === 'create' && op.data) {
          const d = sanitizeBillInput(op.data);
          if (!d.psid) throw new Error('PSID required');
          if (!db.prepare('SELECT id FROM bills WHERE psid = ?').get(d.psid)) {
            const cols = Object.keys(d);
            db.prepare(
              `INSERT INTO bills(${cols.join(',')}, imported_at, updated_at) VALUES(${cols
                .map(() => '?')
                .join(',')}, ?, ?)`
            ).run(...Object.values(d), now, now);
            applied++;
          }
        }
      } catch (err) {
        errors.push({
          index: idx,
          error: err instanceof Error ? err.message : 'Sync op failed',
        });
      }
    });
  });

  tx();
  res.json({ applied, errors });
});

// ---------- PDF Import & Original Bill ----------
app.get('/api/imports', requireAuth, (_req, res) => {
  const items = getDb()
    .prepare(
      'SELECT id, filename, district, tehsil, village, imported_by, imported_at, pages, added, duplicates, errors FROM imports ORDER BY id DESC LIMIT 30'
    )
    .all();
  res.json({ items });
});

app.post(
  '/api/import-pdf',
  requireOperator,
  upload.single('file'),
  async (req: AuthenticatedRequest, res) => {
    let district = norm(req.body?.district);
    let tehsil = norm(req.body?.tehsil);
    let village = norm(req.body?.village);
    const allowReimport = String(req.body?.allow_reimport || 'false') === 'true';

    if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
      res.status(400).json({ detail: 'Empty or missing PDF file' });
      return;
    }

    const raw = req.file.buffer;
    const sha = crypto.createHash('sha256').update(raw).digest('hex');
    const db = getDb();

    const old = db
      .prepare('SELECT id, filename, imported_at FROM imports WHERE sha256 = ?')
      .get(sha) as { id: number; filename: string; imported_at: string } | undefined;

    if (old && !allowReimport) {
      res.status(409).json({
        detail: `This exact PDF (${old.filename}) was already imported at ${old.imported_at}. Check 'Retry failed pages' to re-scan without duplicating PSIDs.`,
      });
      return;
    }

    const safeName = path.basename(req.file.originalname || 'abiana.pdf').replace(/[^\w.\-() ]+/g, '_');
    const storedName = `${sha.slice(0, 12)}_${safeName}`;
    const storedPath = path.resolve(PDF_DIR, storedName);
    if (!storedPath.startsWith(PDF_DIR + path.sep)) {
      res.status(400).json({ detail: 'Invalid filename' });
      return;
    }
    fs.writeFileSync(storedPath, raw);

    let extractedPages;
    try {
      extractedPages = await extractPdfPages(raw);
    } catch (err) {
      res.status(400).json({
        detail: `Could not read PDF: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    if ((!district || !tehsil || !village) && extractedPages.length > 0) {
      try {
        const firstParsed = parseBillPageFromGeometry(
          extractedPages[0].text,
          extractedPages[0].words,
          extractedPages[0].width,
          extractedPages[0].height,
          district,
          tehsil,
          village
        );
        district = district || firstParsed.district;
        tehsil = tehsil || firstParsed.tehsil;
        village = village || firstParsed.village || safeName.replace(/\.pdf$/i, '');
      } catch {
        // fallback handled below
      }
    }

    if (!district || !tehsil || !village) {
      res.status(400).json({ detail: 'District, Tehsil, and Village name are required' });
      return;
    }

    const pages = extractedPages.length;
    let added = 0;
    let duplicates = 0;
    let errors = 0;
    const failedPages: { page: number; error: string; snippet: string }[] = [];
    const now = nowIso();

    const checkPsid = db.prepare('SELECT id FROM bills WHERE psid = ?');
    const insertBill = db.prepare(
      `INSERT INTO bills(district, tehsil, village, year, season, khata, owner, father, psid, issue_date, due_date, amount_before, amount_after, area, bill_number, source_pdf, source_page, payment_status, imported_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'Unverified',?,?)`
    );

    const tx = db.transaction(() => {
      for (const p of extractedPages) {
        try {
          const parsed = parseBillPageFromGeometry(
            p.text,
            p.words,
            p.width,
            p.height,
            district,
            tehsil,
            village
          );
          if (checkPsid.get(parsed.psid)) {
            duplicates++;
          } else {
            insertBill.run(
              parsed.district,
              parsed.tehsil,
              parsed.village,
              parsed.year,
              parsed.season,
              parsed.khata,
              parsed.owner,
              parsed.father,
              parsed.psid,
              parsed.issue_date,
              parsed.due_date,
              parsed.amount_before,
              parsed.amount_after,
              parsed.area,
              parsed.bill_number,
              storedName,
              p.pageNumber,
              now,
              now
            );
            added++;
          }
        } catch (exc) {
          errors++;
          failedPages.push({
            page: p.pageNumber,
            error: exc instanceof Error ? exc.message : String(exc),
            snippet: p.text.slice(0, 700),
          });
        }
      }

      db.prepare('INSERT OR IGNORE INTO locations(district, tehsil, village) VALUES(?, ?, ?)').run(
        district,
        tehsil,
        village
      );
      db.prepare(
        `INSERT INTO imports(sha256, filename, district, tehsil, village, imported_by, imported_at, pages, added, duplicates, errors, error_details)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(sha256) DO UPDATE SET
           imported_at=excluded.imported_at,
           added=imports.added+excluded.added,
           duplicates=excluded.duplicates,
           errors=excluded.errors,
           error_details=excluded.error_details`
      ).run(
        sha,
        safeName,
        district,
        tehsil,
        village,
        req.user?.username || 'operator',
        now,
        pages,
        added,
        duplicates,
        errors,
        JSON.stringify(failedPages)
      );
    });

    tx();
    res.json({
      filename: safeName,
      pages,
      added,
      duplicates,
      errors,
      failed_pages: failedPages,
    });
  }
);

app.get('/api/bills/:billId/original-pdf', requireAuth, async (req, res) => {
  const billId = Number(req.params.billId);
  if (!Number.isInteger(billId)) {
    res.status(400).json({ detail: 'Invalid bill ID' });
    return;
  }
  const row = getDb()
    .prepare('SELECT psid, source_pdf, source_page FROM bills WHERE id = ?')
    .get(billId) as { psid: string; source_pdf: string; source_page: number | null } | undefined;

  if (!row || !row.source_pdf || !row.source_page) {
    res.status(404).json({ detail: 'Original PDF page reference not available for this record' });
    return;
  }

  try {
    const pdfBytes = await extractSinglePagePdfBytes(row.source_pdf, row.source_page);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="Original_Bill_${row.psid.replace(/[^\d]/g, '')}.pdf"`
    );
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    res.status(404).json({
      detail: err instanceof Error ? err.message : 'Original PDF page could not be loaded',
    });
  }
});

// ---------- Exports & Reports ----------
function queryExportRows(query: Record<string, unknown>): BillRow[] {
  const idList = splitCsv(query.ids)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  const { where, args } = buildBillsWhere({
    districts: splitCsv(query.districts),
    tehsils: splitCsv(query.tehsils),
    villages: splitCsv(query.villages),
    years: splitCsv(query.years),
    seasons: splitCsv(query.seasons),
    statuses: splitCsv(query.statuses),
    khata: String(query.khata || ''),
    owner: String(query.owner || ''),
    father: String(query.father || ''),
    psid: String(query.psid || ''),
    q: String(query.q || ''),
    ids: idList.length > 0 ? idList : undefined,
  });

  return getDb()
    .prepare(
      `SELECT * FROM bills ${where} ORDER BY district, tehsil, village, year, season, CAST(khata AS INTEGER), khata`
    )
    .all(...args) as BillRow[];
}

app.get('/api/export/excel', requireAuth, async (req, res) => {
  const rows = queryExportRows(req.query as Record<string, unknown>);
  const buf = await buildExcelBuffer(rows);
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', 'attachment; filename="Abiana_Records.xlsx"');
  res.send(buf);
});

app.get('/api/export/pdf', requireAuth, (req, res) => {
  const rows = queryExportRows(req.query as Record<string, unknown>);
  const buf = buildPdfBuffer(rows);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="Abiana_Records.pdf"');
  res.send(buf);
});

app.get('/api/reports/summary', requireAuth, (req, res) => {
  const { where, args } = buildBillsWhere({
    districts: splitCsv(req.query.districts),
    tehsils: splitCsv(req.query.tehsils),
    villages: splitCsv(req.query.villages),
    years: splitCsv(req.query.years),
    seasons: splitCsv(req.query.seasons),
    statuses: splitCsv(req.query.statuses),
  });

  const db = getDb();
  const overall = db
    .prepare(
      `SELECT
        COUNT(*) AS total_bills,
        COUNT(DISTINCT village || '|' || COALESCE(khata,'')) AS total_khatas,
        COALESCE(SUM(amount_before), 0) AS total_before,
        COALESCE(SUM(amount_after), 0) AS total_after,
        SUM(CASE WHEN payment_status='Paid' THEN 1 ELSE 0 END) AS paid_count,
        COALESCE(SUM(CASE WHEN payment_status='Paid' THEN amount_before ELSE 0 END), 0) AS paid_amount,
        SUM(CASE WHEN payment_status='Unpaid' THEN 1 ELSE 0 END) AS unpaid_count,
        COALESCE(SUM(CASE WHEN payment_status='Unpaid' THEN amount_before ELSE 0 END), 0) AS unpaid_amount,
        SUM(CASE WHEN payment_status='Verification Failed' THEN 1 ELSE 0 END) AS failed_count,
        SUM(CASE WHEN payment_status IN ('Unverified','Possible Paid') THEN 1 ELSE 0 END) AS unverified_count
      FROM bills ${where}`
    )
    .get(...args);

  const groupQ = (cols: string) =>
    db
      .prepare(
        `SELECT ${cols},
          COUNT(*) AS bills,
          COUNT(DISTINCT COALESCE(khata,'')) AS khatas,
          COALESCE(SUM(amount_before), 0) AS amount_before,
          COALESCE(SUM(amount_after), 0) AS amount_after,
          SUM(CASE WHEN payment_status='Paid' THEN 1 ELSE 0 END) AS paid,
          SUM(CASE WHEN payment_status='Unpaid' THEN 1 ELSE 0 END) AS unpaid
        FROM bills ${where}
        GROUP BY ${cols}
        ORDER BY ${cols}`
      )
      .all(...args);

  const byKhata = db
    .prepare(
      `SELECT district, tehsil, village, khata,
        COUNT(*) AS bills,
        GROUP_CONCAT(DISTINCT owner) AS owners,
        COALESCE(SUM(amount_before), 0) AS amount_before,
        SUM(CASE WHEN payment_status='Paid' THEN 1 ELSE 0 END) AS paid,
        SUM(CASE WHEN payment_status='Unpaid' THEN 1 ELSE 0 END) AS unpaid
      FROM bills ${where}
      GROUP BY district, tehsil, village, khata
      ORDER BY district, tehsil, village, CAST(khata AS INTEGER), khata
      LIMIT 500`
    )
    .all(...args);

  res.json({
    overall,
    by_village: groupQ('district, tehsil, village'),
    by_season: groupQ('year, season'),
    by_year: groupQ('year'),
    by_district_tehsil: groupQ('district, tehsil'),
    by_khata: byKhata,
  });
});

// ---------- Payment Verification & Portal Excel Reconciliation ----------
app.post('/api/payments/check', requireOperator, async (req, res) => {
  const apiUrl = getSetting('eabiana_api_url', '').trim();
  const apiKey = getSetting('eabiana_api_key', '').trim();
  const timeoutSec = Math.min(Math.max(Number(getSetting('eabiana_api_timeout', '12') || 12), 2), 60);
  const now = nowIso();
  const db = getDb();

  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
    : [];

  const rows = (
    ids.length > 0
      ? db
          .prepare(`SELECT * FROM bills WHERE id IN (${ids.map(() => '?').join(',')})`)
          .all(...ids)
      : db.prepare("SELECT * FROM bills WHERE payment_status <> 'Paid' LIMIT 200").all()
  ) as { id: number; psid: string; payment_status: string }[];

  if (rows.length === 0) {
    res.json({
      mode: 'empty',
      checked: 0,
      paid: 0,
      unpaid: 0,
      failed: 0,
      message: 'No records selected',
    });
    return;
  }

  if (!apiUrl) {
    const upd = db.prepare(
      "UPDATE bills SET payment_status='Verification Failed', verification_note=?, verified_at=?, updated_at=? WHERE id=?"
    );
    const tx = db.transaction(() => {
      for (const r of rows) {
        if (r.payment_status !== 'Paid') {
          upd.run('No official public e-Abiana API available', now, now, r.id);
        }
      }
    });
    tx();
    res.json({
      mode: 'no_api',
      checked: rows.length,
      paid: 0,
      unpaid: 0,
      failed: rows.length,
      message:
        'No official e-Abiana verification API is configured or publicly authorized. Unverified rows marked as Verification Failed; verify on e-Abiana portal or upload Portal Excel.',
    });
    return;
  }

  let validatedUrl: URL;
  try {
    validatedUrl = await validateSafeExternalUrl(apiUrl);
  } catch (err) {
    res.status(400).json({
      detail: err instanceof Error ? err.message : 'Configured API URL is invalid or restricted',
    });
    return;
  }

  let paid = 0;
  let unpaid = 0;
  let failed = 0;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  for (const r of rows) {
    try {
      const target = new URL(validatedUrl.toString());
      target.searchParams.set('psid', r.psid);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutSec * 1000);
      const resp = await fetch(target.toString(), {
        headers,
        signal: controller.signal,
        redirect: 'error',
      });
      clearTimeout(timer);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = (await resp.json()) as Record<string, unknown>;
      const rawStatus = String(payload.status || payload.bill_status || '')
        .trim()
        .toUpperCase();

      if (rawStatus === 'PAID') {
        const pDate = String(payload.payment_date || '');
        const pMethod = String(payload.payment_method || payload.channel || '');
        db.prepare(
          "UPDATE bills SET payment_status='Paid', payment_date=?, payment_method=?, verification_note='Verified via authorized API', verified_at=?, updated_at=? WHERE id=?"
        ).run(pDate, pMethod, now, now, r.id);
        paid++;
      } else if (rawStatus === 'UNPAID') {
        db.prepare(
          "UPDATE bills SET payment_status='Unpaid', payment_date='', payment_method='', verification_note='Verified via authorized API', verified_at=?, updated_at=? WHERE id=?"
        ).run(now, now, r.id);
        unpaid++;
      } else {
        throw new Error(`Unexpected API status: ${rawStatus || 'empty'}`);
      }
    } catch (err) {
      failed++;
      if (r.payment_status !== 'Paid') {
        db.prepare(
          "UPDATE bills SET payment_status='Verification Failed', verification_note=?, verified_at=?, updated_at=? WHERE id=?"
        ).run(
          String(err instanceof Error ? err.message : err).slice(0, 200),
          now,
          now,
          r.id
        );
      }
    }
  }

  res.json({
    mode: 'api',
    checked: rows.length,
    paid,
    unpaid,
    failed,
    message: 'API verification complete',
  });
});

app.post('/api/payments/manual', requireOperator, (req: AuthenticatedRequest, res) => {
  const id = Number(req.body?.id);
  const status = String(req.body?.payment_status || '');
  if (!Number.isInteger(id) || !ALLOWED_BILL_STATUSES.has(status)) {
    res.status(400).json({ detail: 'Invalid bill ID or status' });
    return;
  }
  const paymentDate = norm(req.body?.payment_date || '');
  const paymentMethod = norm(req.body?.payment_method || '');
  const note =
    norm(req.body?.verification_note || '') ||
    `Manual portal verification by ${req.user?.username || 'operator'}`;
  const now = nowIso();

  getDb()
    .prepare(
      'UPDATE bills SET payment_status=?, payment_date=?, payment_method=?, verification_note=?, verified_at=?, updated_at=? WHERE id=?'
    )
    .run(status, paymentDate, paymentMethod, note, now, now, id);
  res.json({ ok: true });
});

app.post(
  '/api/payments/reconcile-excel',
  requireOperator,
  upload.single('file'),
  async (req, res) => {
    const district = norm(req.body?.district);
    const tehsil = norm(req.body?.tehsil);
    const village = norm(req.body?.village);
    const year = Number(req.body?.year);
    const season = norm(req.body?.season);

    if (!req.file || !req.file.buffer) {
      res.status(400).json({ detail: 'Portal export file is required' });
      return;
    }

    let table: string[][];
    try {
      table = await parsePortalTable(req.file.buffer, req.file.originalname || '');
    } catch (err) {
      res.status(400).json({
        detail: `Could not parse file: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    if (table.length < 2) {
      res.status(400).json({ detail: 'File has no data rows' });
      return;
    }

    const headers = table[0].map((c) => norm(c).toLowerCase());
    const findCol = (...names: string[]) => {
      for (const n of names) {
        const idx = headers.findIndex((h) => h.includes(n));
        if (idx !== -1) return idx;
      }
      return -1;
    };

    const ik = findCol('khata no', 'khata');
    const io = findCol('occupier name', 'owner name', 'owner');
    const ist = findCol('status');
    if (ik === -1 || io === -1) {
      res.status(400).json({ detail: "Columns 'Khata No' and 'Occupier Name' not found" });
      return;
    }

    const portalMap = new Map<string, 'Paid' | 'Unpaid'>();
    let excelUnpaid = 0;
    let excelPaid = 0;

    for (const row of table.slice(1)) {
      if (row.length <= Math.max(ik, io) || !row[ik] || !row[io]) continue;
      const rawStatus =
        ist !== -1 && row.length > ist && row[ist]
          ? row[ist].trim().toUpperCase()
          : 'UNPAID';
      const key = `${norm(row[ik])}||${norm(row[io]).toLowerCase()}`;
      if (rawStatus === 'PAID') {
        portalMap.set(key, 'Paid');
        excelPaid++;
      } else if (rawStatus.includes('UNPAID')) {
        portalMap.set(key, 'Unpaid');
        excelUnpaid++;
      }
    }

    const db = getDb();
    const scope = db
      .prepare(
        'SELECT id, khata, owner FROM bills WHERE district=? AND tehsil=? AND village=? AND year=? AND lower(season)=lower(?)'
      )
      .all(district, tehsil, village, year, season) as {
      id: number;
      khata: string;
      owner: string;
    }[];

    if (scope.length === 0) {
      res.status(404).json({
        detail: 'No saved bills found for selected District/Tehsil/Village/Year/Season',
      });
      return;
    }

    const now = nowIso();
    let matchedPaid = 0;
    let matchedUnpaid = 0;
    let possible = 0;

    const upd = db.prepare(
      'UPDATE bills SET payment_status=?, verification_note=?, verified_at=?, updated_at=? WHERE id=?'
    );

    const tx = db.transaction(() => {
      for (const r of scope) {
        const key = `${norm(r.khata)}||${norm(r.owner).toLowerCase()}`;
        const st = portalMap.get(key);
        if (st === 'Paid') {
          upd.run('Paid', 'Matched PAID in portal Excel', now, now, r.id);
          matchedPaid++;
        } else if (st === 'Unpaid') {
          upd.run('Unpaid', 'Matched UNPAID in portal Excel', now, now, r.id);
          matchedUnpaid++;
        } else {
          upd.run(
            'Possible Paid',
            'Absent from portal Unpaid list (verify manually)',
            now,
            now,
            r.id
          );
          possible++;
        }
      }
    });

    tx();
    res.json({
      excel_unpaid: excelUnpaid,
      excel_paid: excelPaid,
      matched_paid: matchedPaid,
      matched_unpaid: matchedUnpaid,
      possible_paid: possible,
    });
  }
);

// ---------- Admin: Users, Settings, Backup & Restore ----------
app.get('/api/admin/users', requireAdmin, (_req, res) => {
  const items = getDb()
    .prepare(
      'SELECT id, username, full_name, role, is_active, created_at FROM users ORDER BY id'
    )
    .all();
  res.json({ items });
});

app.post('/api/admin/users', requireAdmin, (req, res) => {
  const username = norm(req.body?.username);
  const fullName = norm(req.body?.full_name);
  const password = String(req.body?.password || '');
  const role = String(req.body?.role || 'operator');

  if (!['admin', 'operator', 'viewer'].includes(role)) {
    res.status(400).json({ detail: 'Invalid role' });
    return;
  }
  if (!username || !fullName) {
    res.status(400).json({ detail: 'Username and full name are required' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ detail: 'Password must be at least 6 characters' });
    return;
  }
  const db = getDb();
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    res.status(409).json({ detail: 'Username already exists' });
    return;
  }
  db.prepare(
    'INSERT INTO users(username, full_name, password_hash, role, is_active, created_at) VALUES(?,?,?,?,1,?)'
  ).run(username, fullName, hashPassword(password), role, nowIso());
  res.json({ ok: true });
});

app.put('/api/admin/users/:uid', requireAdmin, (req: AuthenticatedRequest, res) => {
  const uid = Number(req.params.uid);
  if (!Number.isInteger(uid)) {
    res.status(400).json({ detail: 'Invalid user id' });
    return;
  }
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(uid)) {
    res.status(404).json({ detail: 'User not found' });
    return;
  }

  if (req.body?.full_name !== undefined) {
    db.prepare('UPDATE users SET full_name = ? WHERE id = ?').run(
      norm(req.body.full_name),
      uid
    );
  }
  if (['admin', 'operator', 'viewer'].includes(String(req.body?.role))) {
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(req.body.role, uid);
  }
  if (req.body?.is_active !== undefined) {
    const active = Number(req.body.is_active) ? 1 : 0;
    if (uid === req.user?.id && active === 0) {
      res.status(400).json({ detail: 'Cannot disable your own active admin account' });
      return;
    }
    db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(active, uid);
  }
  if (req.body?.password) {
    const pw = String(req.body.password);
    if (pw.length < 6) {
      res.status(400).json({ detail: 'Password must be at least 6 characters' });
      return;
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
      hashPassword(pw),
      uid
    );
  }
  res.json({ ok: true });
});

app.get('/api/admin/settings', requireAdmin, (_req, res) => {
  const key = getSetting('eabiana_api_key', '');
  res.json({
    eabiana_api_url: getSetting('eabiana_api_url', ''),
    eabiana_api_key_set: Boolean(key),
    eabiana_api_timeout: getSetting('eabiana_api_timeout', '12'),
  });
});

app.put('/api/admin/settings', requireAdmin, async (req, res) => {
  const url = String(req.body?.eabiana_api_url || '').trim();
  const key = String(req.body?.eabiana_api_key || '').trim();
  const timeout = String(req.body?.eabiana_api_timeout || '12').trim();

  if (url) {
    try {
      await validateSafeExternalUrl(url);
    } catch (err) {
      res.status(400).json({
        detail: err instanceof Error ? err.message : 'Invalid external API URL',
      });
      return;
    }
  }

  const db = getDb();
  const upsert = db.prepare(
    'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
  );
  upsert.run('eabiana_api_url', url);
  if (key !== '') {
    upsert.run('eabiana_api_key', key);
  }
  upsert.run('eabiana_api_timeout', timeout);
  res.json({ ok: true });
});

app.get('/api/admin/backups', requireAdmin, (_req, res) => {
  const items = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const st = fs.statSync(path.join(BACKUP_DIR, f));
      return {
        name: f,
        size: st.size,
        modified: new Date(st.mtimeMs).toISOString().slice(0, 19),
        mtimeMs: st.mtimeMs,
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map(({ name, size, modified }) => ({ name, size, modified }));
  res.json({ items });
});

app.post('/api/admin/backups', requireAdmin, async (_req, res) => {
  const dest = await createBackupFile();
  const st = fs.statSync(dest);
  res.json({ name: path.basename(dest), size: st.size });
});

app.get('/api/admin/backups/:filename', requireAdmin, (req, res) => {
  const safeName = path.basename(String(req.params.filename || ''));
  const target = path.resolve(BACKUP_DIR, safeName);
  if (!target.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(target)) {
    res.status(404).json({ detail: 'Backup not found' });
    return;
  }
  res.download(target, safeName);
});

app.post(
  '/api/admin/restore',
  requireAdmin,
  upload.single('file'),
  async (req, res) => {
    if (!req.file || !req.file.buffer) {
      res.status(400).json({ detail: 'Backup .db file required' });
      return;
    }
    const tmp = path.resolve(BACKUP_DIR, `_restore_${Date.now()}.db`);
    fs.writeFileSync(tmp, req.file.buffer);
    try {
      await restoreDatabaseFromFile(tmp);
      res.json({ ok: true, message: 'Database restored safely' });
    } catch (err) {
      res.status(400).json({
        detail: `Restore failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }
);

// ---------- Vite / Static Serving ----------
async function startServer() {
  const port = Number(process.env.PORT || 3000);
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Village Record Manager listening on http://0.0.0.0:${port}`);
  });
}

startServer();
