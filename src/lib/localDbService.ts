import {
  computeSha256Hex,
  extractPdfPagesBrowser,
  norm,
  parseBillPageFromGeometry,
} from './pdfClientParser';
import { OfflineStore, type LocalUserRecord } from './offline';
import type {
  Bill,
  BillsFacets,
  FailedPageInfo,
  ImportLog,
  LocationItem,
  LocationsResponse,
  PaymentStatus,
  ReportsData,
  User,
  UserRole,
} from '../types';

export const DEFAULT_ADMIN_UID = 'local-admin';
export const DEFAULT_ADMIN_EMAIL = 'rashidjameel60@gmail.com';
export const DEFAULT_ADMIN_NAME = 'Rashid Jameel';

export const DEFAULT_DISTRICTS: Record<string, string[]> = {
  Sahiwal: ['Sahiwal', 'Chichawatni'],
  Pakpattan: ['Arifwala'],
  Okara: ['Okara'],
  Khanewal: ['Mian Channu'],
  Faisalabad: ['Tandlianwala'],
};

const ALLOWED_STATUSES = new Set<PaymentStatus>([
  'Unverified',
  'Paid',
  'Unpaid',
  'Verification Failed',
  'Possible Paid',
]);

function clip(val: unknown, max: number): string {
  const s = norm(val);
  return s.length > max ? s.slice(0, max) : s;
}

function sanitizePsid(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40);
}

function coerceYear(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Math.trunc(Number(val));
  if (!Number.isFinite(n) || n < 1900 || n > 2100) return null;
  return n;
}

function coerceMoney(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

function coerceSeason(val: unknown): '' | 'Rabi' | 'Kharif' {
  const s = norm(val).toLowerCase();
  if (s === 'rabi') return 'Rabi';
  if (s === 'kharif') return 'Kharif';
  return '';
}

function coerceStatus(val: unknown): PaymentStatus {
  const s = String(val ?? 'Unverified') as PaymentStatus;
  return ALLOWED_STATUSES.has(s) ? s : 'Unverified';
}

function nowStamp(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

async function hashPassword(password: string): Promise<string> {
  if (!password) return '';
  const buf = new TextEncoder().encode(`vrm-local-salt:${password}`);
  return computeSha256Hex(buf.buffer as ArrayBuffer);
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Operation timed out')), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function makeLocationId(district: string, tehsil: string, village: string): string {
  const raw = `${norm(district).toLowerCase()}|${norm(tehsil).toLowerCase()}|${norm(village).toLowerCase()}`;
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hex = (h >>> 0).toString(16).padStart(8, '0');
  const slug = `${district}_${tehsil}_${village || 'all'}`
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 90);
  return `${slug || 'loc'}_${hex}`;
}

export function sortBillsList(rows: Bill[]): Bill[] {
  return rows.sort((a, b) => {
    const cmp1 = `${a.district}|${a.tehsil}|${a.village}`.localeCompare(
      `${b.district}|${b.tehsil}|${b.village}`
    );
    if (cmp1 !== 0) return cmp1;
    const yDiff = (b.year ?? 0) - (a.year ?? 0);
    if (yDiff !== 0) return yDiff;
    const ka = Number.parseInt(a.khata, 10);
    const kb = Number.parseInt(b.khata, 10);
    if (!Number.isNaN(ka) && !Number.isNaN(kb) && ka !== kb) return ka - kb;
    return a.khata.localeCompare(b.khata) || a.owner.localeCompare(b.owner);
  });
}

function toPublicUser(u: LocalUserRecord): User {
  return {
    uid: u.uid,
    displayName: u.displayName,
    email: u.email,
    role: u.role,
    isActive: u.isActive,
    createdAt: u.createdAt,
  };
}

export async function ensureLocalDefaults(): Promise<void> {
  const existingUsers = await OfflineStore.getAllUsers();
  if (existingUsers.length === 0) {
    const cachedUser = await OfflineStore.getMeta<User>('user');
    await OfflineStore.putUser({
      uid: DEFAULT_ADMIN_UID,
      displayName: cachedUser?.displayName || DEFAULT_ADMIN_NAME,
      email: cachedUser?.email || DEFAULT_ADMIN_EMAIL,
      role: 'admin',
      isActive: true,
      passwordHash: '',
      createdAt: nowStamp(),
    });
  }

  const existingLocs = await OfflineStore.getAllLocations();
  if (existingLocs.length === 0) {
    const seedLocs: LocationItem[] = [];
    for (const [district, tehsils] of Object.entries(DEFAULT_DISTRICTS)) {
      for (const tehsil of tehsils) {
        seedLocs.push({
          id: makeLocationId(district, tehsil, ''),
          district,
          tehsil,
          village: '',
          createdBy: DEFAULT_ADMIN_UID,
        });
      }
    }
    await OfflineStore.putLocationsBatch(seedLocs);
  }
}

export async function bootstrapLocalSession(): Promise<{
  user: User | null;
  canQuickEnterAdmin: boolean;
}> {
  await ensureLocalDefaults();
  const users = await OfflineStore.getAllUsers();
  const adminRec =
    users.find((u) => u.uid === DEFAULT_ADMIN_UID) ||
    users.find((u) => u.role === 'admin' && u.isActive);
  const canQuickEnterAdmin = Boolean(adminRec && !adminRec.passwordHash);

  const signedOut = await OfflineStore.getMeta<boolean>('local_signed_out');
  if (signedOut) {
    return { user: null, canQuickEnterAdmin };
  }

  const activeUid = await OfflineStore.getMeta<string>('active_local_uid');
  if (activeUid) {
    const match = users.find((u) => u.uid === activeUid && u.isActive && u.role !== 'pending');
    if (match) {
      return { user: toPublicUser(match), canQuickEnterAdmin };
    }
  }

  if (canQuickEnterAdmin && adminRec) {
    await OfflineStore.setMeta('active_local_uid', adminRec.uid);
    return { user: toPublicUser(adminRec), canQuickEnterAdmin };
  }

  return { user: null, canQuickEnterAdmin };
}

export async function quickEnterAdminLocal(): Promise<User> {
  await ensureLocalDefaults();
  const users = await OfflineStore.getAllUsers();
  const adminRec =
    users.find((u) => u.uid === DEFAULT_ADMIN_UID) ||
    users.find((u) => u.role === 'admin' && u.isActive);
  if (!adminRec) {
    throw new Error('Local administrator account not found.');
  }
  if (adminRec.passwordHash) {
    throw new Error('Admin password is enabled. Please sign in with your password.');
  }
  await OfflineStore.setMeta('local_signed_out', false);
  await OfflineStore.setMeta('active_local_uid', adminRec.uid);
  return toPublicUser(adminRec);
}

export async function signInLocal(identifier: string, password: string): Promise<User> {
  await ensureLocalDefaults();
  const clean = norm(identifier).toLowerCase();
  if (!clean) throw new Error('Email or name is required.');

  const users = await OfflineStore.getAllUsers();
  const match = users.find(
    (u) =>
      (u.email || '').toLowerCase() === clean ||
      u.displayName.toLowerCase() === clean
  );
  if (!match) {
    throw new Error('No local user found with that email or name.');
  }
  if (!match.isActive || match.role === 'pending') {
    throw new Error('This account is disabled. Contact Admin to activate it.');
  }
  if (match.passwordHash) {
    const enteredHash = await hashPassword(password);
    if (enteredHash !== match.passwordHash) {
      throw new Error('Incorrect password.');
    }
  }

  await OfflineStore.setMeta('local_signed_out', false);
  await OfflineStore.setMeta('active_local_uid', match.uid);
  return toPublicUser(match);
}

export async function signOutLocal(): Promise<void> {
  await OfflineStore.setMeta('local_signed_out', true);
  await OfflineStore.setMeta('active_local_uid', null);
}

export async function fetchUsersLocal(): Promise<User[]> {
  await ensureLocalDefaults();
  const users = await OfflineStore.getAllUsers();
  return users.map(toPublicUser);
}

export async function createUserLocal(params: {
  displayName: string;
  email: string;
  password: string;
  role: Exclude<UserRole, 'pending'>;
}): Promise<User> {
  await ensureLocalDefaults();
  const safeName = clip(params.displayName, 120);
  const safeEmail = clip(params.email, 200).toLowerCase();
  const password = params.password;
  const role: Exclude<UserRole, 'pending'> =
    params.role === 'admin' || params.role === 'operator' || params.role === 'viewer'
      ? params.role
      : 'viewer';

  if (!safeName) throw new Error('Full name is required');
  if (!safeEmail) throw new Error('Email or username is required');
  if (!password || password.length < 4) {
    throw new Error('Password must be at least 4 characters');
  }

  const users = await OfflineStore.getAllUsers();
  if (users.some((u) => (u.email || '').toLowerCase() === safeEmail)) {
    throw new Error('A user with this email/username already exists.');
  }

  const uid = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const rec: LocalUserRecord = {
    uid,
    displayName: safeName,
    email: safeEmail,
    role,
    isActive: true,
    passwordHash: await hashPassword(password),
    createdAt: nowStamp(),
  };
  await OfflineStore.putUser(rec);
  return toPublicUser(rec);
}

export async function updateUserLocal(
  targetUid: string,
  updates: { role?: UserRole; isActive?: boolean; displayName?: string; password?: string }
): Promise<void> {
  const existing = await OfflineStore.getUserByUid(targetUid);
  if (!existing) throw new Error('User not found');
  const next: LocalUserRecord = {
    ...existing,
    ...(updates.role ? { role: updates.role } : {}),
    ...(typeof updates.isActive === 'boolean' ? { isActive: updates.isActive } : {}),
    ...(updates.displayName ? { displayName: clip(updates.displayName, 120) } : {}),
  };
  if (typeof updates.password === 'string') {
    next.passwordHash = updates.password ? await hashPassword(updates.password) : '';
  }
  await OfflineStore.putUser(next);
}

export async function deleteUserLocal(targetUid: string): Promise<void> {
  if (targetUid === DEFAULT_ADMIN_UID) {
    throw new Error('Cannot remove primary local Administrator account.');
  }
  await OfflineStore.deleteUser(targetUid);
}

export async function fetchLocationsLocal(allBills: Bill[]): Promise<LocationsResponse> {
  await ensureLocalDefaults();
  const locs = (await OfflineStore.getAllLocations()).sort((a, b) =>
    `${a.district}|${a.tehsil}|${a.village}`.localeCompare(
      `${b.district}|${b.tehsil}|${b.village}`
    )
  );

  const districts: Record<string, string[]> = {};
  for (const [d, ts] of Object.entries(DEFAULT_DISTRICTS)) {
    districts[d] = [...ts];
  }
  for (const l of locs) {
    if (!districts[l.district]) districts[l.district] = [];
    if (l.tehsil && !districts[l.district].includes(l.tehsil)) {
      districts[l.district].push(l.tehsil);
    }
  }

  const bvMap = new Map<string, { district: string; tehsil: string; village: string }>();
  for (const b of allBills) {
    if (!b.village) continue;
    const key = `${b.district}|${b.tehsil}|${b.village}`;
    if (!bvMap.has(key)) {
      bvMap.set(key, { district: b.district, tehsil: b.tehsil, village: b.village });
    }
    if (b.district && !districts[b.district]) districts[b.district] = [];
    if (b.district && b.tehsil && !districts[b.district].includes(b.tehsil)) {
      districts[b.district].push(b.tehsil);
    }
  }

  return {
    districts,
    locations: locs,
    bill_villages: Array.from(bvMap.values()),
  };
}

export async function addLocationLocal(
  uid: string,
  district: string,
  tehsil: string,
  village: string
): Promise<void> {
  const d = clip(district, 80);
  const t = clip(tehsil, 80);
  const v = clip(village, 120);
  if (!d || !t) throw new Error('District and Tehsil are required');

  const locId = makeLocationId(d, t, v);
  await OfflineStore.putLocationsBatch([
    {
      id: locId,
      district: d,
      tehsil: t,
      village: v,
      createdBy: uid,
    },
  ]);
}

export async function fetchAllBillsLocal(): Promise<Bill[]> {
  const rows = await OfflineStore.getAllBills();
  return sortBillsList(rows);
}

export function computeFacets(allBills: Bill[]): BillsFacets {
  const districts = new Set<string>();
  const tehsils = new Set<string>();
  const villages = new Set<string>();
  const years = new Set<string>();
  const seasons = new Set<string>();

  for (const b of allBills) {
    if (b.district) districts.add(b.district);
    if (b.tehsil) tehsils.add(b.tehsil);
    if (b.village) villages.add(b.village);
    if (b.year != null) years.add(String(b.year));
    if (b.season) seasons.add(b.season);
  }

  return {
    districts: Array.from(districts).sort(),
    tehsils: Array.from(tehsils).sort(),
    villages: Array.from(villages).sort(),
    years: Array.from(years).sort((a, b) => Number(b) - Number(a)),
    seasons: Array.from(seasons).sort(),
  };
}

export function filterBillsLocal(
  allBills: Bill[],
  filters: {
    districts: string[];
    tehsils: string[];
    villages: string[];
    years: string[];
    seasons: string[];
    statuses: string[];
    khata: string;
    owner: string;
    father: string;
    psid: string;
  }
): Bill[] {
  const fk = filters.khata.trim().toLowerCase();
  const fo = filters.owner.trim().toLowerCase();
  const ff = filters.father.trim().toLowerCase();
  const fp = filters.psid.trim().toLowerCase();

  return allBills.filter((b) => {
    if (filters.districts.length && !filters.districts.includes(b.district)) return false;
    if (filters.tehsils.length && !filters.tehsils.includes(b.tehsil)) return false;
    if (filters.villages.length && !filters.villages.includes(b.village)) return false;
    if (filters.years.length && !filters.years.includes(String(b.year ?? ''))) return false;
    if (filters.seasons.length && !filters.seasons.includes(b.season)) return false;
    if (filters.statuses.length && !filters.statuses.includes(b.payment_status)) return false;
    if (fk && !b.khata.toLowerCase().includes(fk)) return false;
    if (fo && !b.owner.toLowerCase().includes(fo)) return false;
    if (ff && !b.father.toLowerCase().includes(ff)) return false;
    if (fp && !b.psid.toLowerCase().includes(fp)) return false;
    return true;
  });
}

export function computeReportsFromBills(rows: Bill[]): ReportsData {
  const khataKeys = new Set<string>();
  let total_before = 0;
  let total_after = 0;
  let paid_count = 0;
  let paid_amount = 0;
  let unpaid_count = 0;
  let unpaid_amount = 0;
  let failed_count = 0;
  let unverified_count = 0;

  const villageMap = new Map<
    string,
    {
      district: string;
      tehsil: string;
      village: string;
      bills: number;
      khatas: Set<string>;
      amount_before: number;
      amount_after: number;
      paid: number;
      unpaid: number;
    }
  >();

  const seasonMap = new Map<
    string,
    {
      year: number | null;
      season: string;
      bills: number;
      khatas: Set<string>;
      amount_before: number;
      paid: number;
      unpaid: number;
    }
  >();

  const dtMap = new Map<
    string,
    {
      district: string;
      tehsil: string;
      bills: number;
      khatas: Set<string>;
      amount_before: number;
    }
  >();

  const khataMap = new Map<
    string,
    {
      district: string;
      tehsil: string;
      village: string;
      khata: string;
      owners: Set<string>;
      bills: number;
      amount_before: number;
      paid: number;
      unpaid: number;
    }
  >();

  for (const r of rows) {
    const ab = Number(r.amount_before || 0);
    const aa = Number(r.amount_after || 0);
    total_before += ab;
    total_after += aa;
    khataKeys.add(`${r.village}|${r.khata || ''}`);

    if (r.payment_status === 'Paid') {
      paid_count++;
      paid_amount += ab;
    } else if (r.payment_status === 'Unpaid') {
      unpaid_count++;
      unpaid_amount += ab;
    } else if (r.payment_status === 'Verification Failed') {
      failed_count++;
    } else {
      unverified_count++;
    }

    const vk = `${r.district}|${r.tehsil}|${r.village}`;
    let vEntry = villageMap.get(vk);
    if (!vEntry) {
      vEntry = {
        district: r.district,
        tehsil: r.tehsil,
        village: r.village,
        bills: 0,
        khatas: new Set(),
        amount_before: 0,
        amount_after: 0,
        paid: 0,
        unpaid: 0,
      };
      villageMap.set(vk, vEntry);
    }
    vEntry.bills++;
    vEntry.khatas.add(r.khata || '');
    vEntry.amount_before += ab;
    vEntry.amount_after += aa;
    if (r.payment_status === 'Paid') vEntry.paid++;
    if (r.payment_status === 'Unpaid') vEntry.unpaid++;

    const sk = `${r.year ?? ''}|${r.season}`;
    let sEntry = seasonMap.get(sk);
    if (!sEntry) {
      sEntry = {
        year: r.year,
        season: r.season,
        bills: 0,
        khatas: new Set(),
        amount_before: 0,
        paid: 0,
        unpaid: 0,
      };
      seasonMap.set(sk, sEntry);
    }
    sEntry.bills++;
    sEntry.khatas.add(r.khata || '');
    sEntry.amount_before += ab;
    if (r.payment_status === 'Paid') sEntry.paid++;
    if (r.payment_status === 'Unpaid') sEntry.unpaid++;

    const dtk = `${r.district}|${r.tehsil}`;
    let dtEntry = dtMap.get(dtk);
    if (!dtEntry) {
      dtEntry = {
        district: r.district,
        tehsil: r.tehsil,
        bills: 0,
        khatas: new Set(),
        amount_before: 0,
      };
      dtMap.set(dtk, dtEntry);
    }
    dtEntry.bills++;
    dtEntry.khatas.add(r.khata || '');
    dtEntry.amount_before += ab;

    const kk = `${r.district}|${r.tehsil}|${r.village}|${r.khata}`;
    let kEntry = khataMap.get(kk);
    if (!kEntry) {
      kEntry = {
        district: r.district,
        tehsil: r.tehsil,
        village: r.village,
        khata: r.khata,
        owners: new Set(),
        bills: 0,
        amount_before: 0,
        paid: 0,
        unpaid: 0,
      };
      khataMap.set(kk, kEntry);
    }
    kEntry.bills++;
    if (r.owner) kEntry.owners.add(r.owner);
    kEntry.amount_before += ab;
    if (r.payment_status === 'Paid') kEntry.paid++;
    if (r.payment_status === 'Unpaid') kEntry.unpaid++;
  }

  return {
    overall: {
      total_bills: rows.length,
      total_khatas: khataKeys.size,
      total_before,
      total_after,
      paid_count,
      paid_amount,
      unpaid_count,
      unpaid_amount,
      failed_count,
      unverified_count,
    },
    by_village: Array.from(villageMap.values())
      .map((v) => ({ ...v, khatas: v.khatas.size }))
      .sort((a, b) => a.village.localeCompare(b.village)),
    by_season: Array.from(seasonMap.values())
      .map((s) => ({ ...s, khatas: s.khatas.size }))
      .sort((a, b) => (b.year ?? 0) - (a.year ?? 0)),
    by_district_tehsil: Array.from(dtMap.values()).map((d) => ({
      ...d,
      khatas: d.khatas.size,
    })),
    by_khata: Array.from(khataMap.values())
      .slice(0, 500)
      .map((k) => ({
        district: k.district,
        tehsil: k.tehsil,
        village: k.village,
        khata: k.khata,
        owners: Array.from(k.owners).join(', '),
        bills: k.bills,
        amount_before: k.amount_before,
        paid: k.paid,
        unpaid: k.unpaid,
      })),
  };
}

export async function createOrUpdateBillLocal(
  uid: string,
  data: Partial<Bill>,
  allBills: Bill[],
  existingId?: string
): Promise<Bill> {
  const psid = sanitizePsid(existingId || data.psid);
  if (!psid) throw new Error('PSID is required (digits/letters/hyphens only)');

  const district = clip(data.district, 80);
  const tehsil = clip(data.tehsil, 80);
  const village = clip(data.village, 120);
  if (!district || !tehsil || !village) {
    throw new Error('District, Tehsil, and Village are required');
  }

  const now = nowStamp();
  const prev = existingId ? allBills.find((b) => b.id === existingId) : undefined;
  if (!existingId && allBills.some((b) => b.id === psid || b.psid === psid)) {
    throw new Error(`Duplicate PSID already exists (${psid})`);
  }

  const saved: Bill = {
    id: psid,
    district,
    tehsil,
    village,
    year: coerceYear(data.year),
    season: coerceSeason(data.season),
    khata: clip(data.khata, 60),
    owner: clip(data.owner, 160),
    father: clip(data.father, 160),
    psid,
    issue_date: clip(data.issue_date, 30),
    due_date: clip(data.due_date, 30),
    amount_before: coerceMoney(data.amount_before),
    amount_after: coerceMoney(data.amount_after),
    area: clip(data.area, 80),
    bill_number: clip(data.bill_number, 60),
    payment_status: coerceStatus(data.payment_status),
    payment_date: clip(data.payment_date, 30),
    payment_method: clip(data.payment_method, 80),
    verification_note: clip(data.verification_note, 300),
    verified_at: clip(data.verified_at, 40),
    source_pdf: prev?.source_pdf || clip(data.source_pdf, 200),
    source_page:
      prev?.source_page ??
      (data.source_page && Number.isInteger(Number(data.source_page)) && Number(data.source_page) >= 1
        ? Math.trunc(Number(data.source_page))
        : null),
    createdBy: prev?.createdBy || uid,
    imported_at: prev?.imported_at || now,
    updated_at: now,
  };

  await OfflineStore.putBillsBatch([saved]);
  await addLocationLocal(uid, district, tehsil, village);
  return saved;
}

export async function bulkDeleteBillsLocal(ids: string[]): Promise<void> {
  const unique = Array.from(new Set(ids)).filter(Boolean);
  await OfflineStore.deleteBillsBatch(unique);
}

export async function importPdfLocal(params: {
  uid: string;
  userName: string;
  file: File;
  district: string;
  tehsil: string;
  village: string;
  preferPdfMetadata?: boolean;
  skipAlreadyImported?: boolean;
  knownLocationKeys?: Set<string>;
  allowReimport: boolean;
  existingPsids: Set<string>;
  onProgress?: (msg: string) => void;
}): Promise<{
  filename: string;
  village: string;
  pages: number;
  added: number;
  duplicates: number;
  errors: number;
  skippedFile?: boolean;
  failed_pages: FailedPageInfo[];
  addedBills: Bill[];
}> {
  const {
    uid,
    userName,
    file,
    preferPdfMetadata,
    skipAlreadyImported,
    knownLocationKeys,
    allowReimport,
    existingPsids,
    onProgress,
  } = params;

  const safeName = clip(file.name.replace(/[^\w.\-() ]+/g, '_') || 'abiana.pdf', 200);
  const rawBuffer = await file.arrayBuffer();
  const sha = await computeSha256Hex(rawBuffer);

  const oldLog = await OfflineStore.getImportById(sha);
  if (oldLog && !allowReimport) {
    if (skipAlreadyImported) {
      return {
        filename: oldLog.filename || safeName,
        village: oldLog.village || file.name.replace(/\.pdf$/i, '').trim(),
        pages: 0,
        added: 0,
        duplicates: 0,
        errors: 0,
        skippedFile: true,
        failed_pages: [],
        addedBills: [],
      };
    }
    throw new Error(
      `This exact PDF (${oldLog.filename || file.name}) was already imported at ${oldLog.imported_at}. Check 'Retry failed pages' to re-scan without duplicating PSIDs.`
    );
  }

  // Save raw PDF blob locally with 3s timeout so storage limits never stall batch import
  const blobSavePromise = withTimeout(OfflineStore.putPdfBlob(sha, rawBuffer), 3000).catch(
    () => {}
  );

  onProgress?.('Extracting PDF pages...');
  const extractedPages = await extractPdfPagesBrowser(rawBuffer, (done, total) => {
    onProgress?.(`Reading page ${done} / ${total}...`);
  });

  let district = clip(params.district, 80);
  let tehsil = clip(params.tehsil, 80);
  let village = clip(params.village, 120);

  if ((preferPdfMetadata || !district || !tehsil || !village) && extractedPages.length > 0) {
    try {
      const p1 = parseBillPageFromGeometry(
        extractedPages[0].text,
        extractedPages[0].words,
        extractedPages[0].width,
        extractedPages[0].height,
        district,
        tehsil,
        village
      );
      if (preferPdfMetadata) {
        district = clip(p1.district, 80) || district;
        tehsil = clip(p1.tehsil, 80) || tehsil;
        village = clip(p1.village, 120) || village || clip(file.name.replace(/\.pdf$/i, ''), 120);
      } else {
        district = district || clip(p1.district, 80);
        tehsil = tehsil || clip(p1.tehsil, 80);
        village = village || clip(p1.village || file.name.replace(/\.pdf$/i, ''), 120);
      }
    } catch {
      if (preferPdfMetadata && !village) {
        village = clip(file.name.replace(/\.pdf$/i, ''), 120);
      }
    }
  }

  if (!district || !tehsil || !village) {
    await blobSavePromise;
    throw new Error('District, Tehsil, and Village name are required');
  }

  const pages = extractedPages.length;
  let added = 0;
  let duplicates = 0;
  let errors = 0;
  const failedPages: FailedPageInfo[] = [];
  const addedBills: Bill[] = [];
  const seenInFile = new Set<string>();
  const nowStr = nowStamp();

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
      const psid = sanitizePsid(parsed.psid);
      if (!psid) throw new Error('Invalid PSID format');

      if (existingPsids.has(psid) || seenInFile.has(psid)) {
        duplicates++;
        continue;
      }
      seenInFile.add(psid);
      existingPsids.add(psid);

      addedBills.push({
        id: psid,
        district: clip(parsed.district || district, 80),
        tehsil: clip(parsed.tehsil || tehsil, 80),
        village: clip(parsed.village || village, 120),
        year: coerceYear(parsed.year),
        season: coerceSeason(parsed.season),
        khata: clip(parsed.khata, 60),
        owner: clip(parsed.owner, 160),
        father: clip(parsed.father, 160),
        psid,
        issue_date: clip(parsed.issue_date, 30),
        due_date: clip(parsed.due_date, 30),
        amount_before: coerceMoney(parsed.amount_before),
        amount_after: coerceMoney(parsed.amount_after),
        area: clip(parsed.area, 80),
        bill_number: clip(parsed.bill_number, 60),
        payment_status: 'Unverified',
        payment_date: '',
        payment_method: '',
        verification_note: '',
        verified_at: '',
        source_pdf: sha,
        source_page: Math.trunc(p.pageNumber),
        createdBy: uid,
        imported_at: nowStr,
        updated_at: nowStr,
      });
      added++;
    } catch (exc) {
      errors++;
      failedPages.push({
        page: p.pageNumber,
        error: exc instanceof Error ? exc.message : String(exc),
        snippet: p.text.slice(0, 700),
      });
    }
  }

  onProgress?.(`Saving ${addedBills.length} bills locally...`);
  if (addedBills.length > 0) {
    await OfflineStore.putBillsBatch(addedBills);
  }

  const locKey = `${district.toLowerCase()}|${tehsil.toLowerCase()}|${village.toLowerCase()}`;
  if (!knownLocationKeys || !knownLocationKeys.has(locKey)) {
    await addLocationLocal(uid, district, tehsil, village);
    knownLocationKeys?.add(locKey);
  }

  const nextLog: ImportLog = {
    id: sha,
    sha256: sha,
    filename: safeName,
    district,
    tehsil,
    village,
    importedByUid: uid,
    imported_by: clip(userName, 120),
    imported_at: nowStr,
    pages,
    added: (oldLog?.added || 0) + added,
    duplicates,
    errors,
  };
  await OfflineStore.putImportLog(nextLog);
  await blobSavePromise;

  return {
    filename: safeName,
    village,
    pages,
    added,
    duplicates,
    errors,
    failed_pages: failedPages,
    addedBills,
  };
}

export async function fetchImportsLocal(): Promise<ImportLog[]> {
  const logs = await OfflineStore.getAllImports();
  return logs.sort((a, b) => (b.imported_at || '').localeCompare(a.imported_at || '')).slice(0, 100);
}

export async function updatePaymentManualLocal(params: {
  bill: Bill;
  payment_status: PaymentStatus;
  payment_date: string;
  payment_method: string;
  operatorName: string;
}): Promise<Bill> {
  const nowStr = nowStamp();
  const updated: Bill = {
    ...params.bill,
    payment_status: coerceStatus(params.payment_status),
    payment_date: clip(params.payment_date, 30),
    payment_method: clip(params.payment_method, 80),
    verification_note: clip(`Manual portal verification by ${params.operatorName}`, 300),
    verified_at: nowStr,
    updated_at: nowStr,
  };
  await OfflineStore.putBillsBatch([updated]);
  return updated;
}

export async function fetchAppSettingsLocal(): Promise<{
  eabiana_api_url: string;
  eabiana_api_timeout: string;
}> {
  const saved = await OfflineStore.getMeta<{
    eabiana_api_url?: string;
    eabiana_api_timeout?: string;
  }>('app_settings');
  return {
    eabiana_api_url: saved?.eabiana_api_url || '',
    eabiana_api_timeout: saved?.eabiana_api_timeout || '12',
  };
}

export async function saveAppSettingsLocal(apiUrl: string, timeoutSec: string): Promise<void> {
  const url = clip(apiUrl, 300);
  if (url && !/^https:\/\//i.test(url)) {
    throw new Error('Authorized API URL must start with https://');
  }
  await OfflineStore.setMeta('app_settings', {
    eabiana_api_url: url,
    eabiana_api_timeout: clip(timeoutSec || '12', 10),
  });
}

export async function checkPaymentsBatchLocal(params: {
  selectedBills: Bill[];
}): Promise<{
  checked: number;
  paid: number;
  unpaid: number;
  failed: number;
  message: string;
  updatedBills: Bill[];
}> {
  const settings = await fetchAppSettingsLocal();
  const apiUrl = settings.eabiana_api_url.trim();
  const timeoutSec = Math.min(Math.max(Number(settings.eabiana_api_timeout || 12), 2), 60);

  const targets = params.selectedBills.filter((b) => b.payment_status !== 'Paid').slice(0, 200);
  if (targets.length === 0) {
    return {
      checked: 0,
      paid: 0,
      unpaid: 0,
      failed: 0,
      message: 'No unpaid records selected',
      updatedBills: [],
    };
  }

  const nowStr = nowStamp();
  const updatedBills: Bill[] = [];

  if (!apiUrl || !navigator.onLine) {
    for (const b of targets) {
      updatedBills.push({
        ...b,
        payment_status: 'Verification Failed',
        verification_note: !navigator.onLine
          ? 'Offline mode — verify via FORM-2 Excel upload or manual Paid/Unpaid buttons'
          : 'No official public e-Abiana API configured',
        verified_at: nowStr,
        updated_at: nowStr,
      });
    }
    await OfflineStore.putBillsBatch(updatedBills);
    return {
      checked: targets.length,
      paid: 0,
      unpaid: 0,
      failed: targets.length,
      message: !navigator.onLine
        ? 'App is in Offline Mode. Upload FORM-2 Excel/CSV below or mark Paid/Unpaid manually.'
        : 'No official e-Abiana verification API is configured. Upload FORM-2 Excel or mark Paid/Unpaid manually.',
      updatedBills,
    };
  }

  let paid = 0;
  let unpaid = 0;
  let failed = 0;

  for (const b of targets) {
    try {
      const targetUrl = new URL(apiUrl);
      targetUrl.searchParams.set('psid', b.psid);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutSec * 1000);
      const resp = await fetch(targetUrl.toString(), {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = (await resp.json()) as Record<string, unknown>;
      const rawStatus = String(payload.status || payload.bill_status || '')
        .trim()
        .toUpperCase();

      if (rawStatus === 'PAID') {
        updatedBills.push({
          ...b,
          payment_status: 'Paid',
          payment_date: clip(payload.payment_date || '', 30),
          payment_method: clip(payload.payment_method || payload.channel || '', 80),
          verification_note: 'Verified via authorized API',
          verified_at: nowStr,
          updated_at: nowStr,
        });
        paid++;
      } else if (rawStatus === 'UNPAID') {
        updatedBills.push({
          ...b,
          payment_status: 'Unpaid',
          payment_date: '',
          payment_method: '',
          verification_note: 'Verified via authorized API',
          verified_at: nowStr,
          updated_at: nowStr,
        });
        unpaid++;
      } else {
        throw new Error(`Unexpected status: ${rawStatus || 'empty'}`);
      }
    } catch (err) {
      failed++;
      updatedBills.push({
        ...b,
        payment_status: 'Verification Failed',
        verification_note: clip(err instanceof Error ? err.message : String(err), 300),
        verified_at: nowStr,
        updated_at: nowStr,
      });
    }
  }

  await OfflineStore.putBillsBatch(updatedBills);
  return {
    checked: targets.length,
    paid,
    unpaid,
    failed,
    message: 'API verification complete',
    updatedBills,
  };
}

export async function reconcilePortalTableLocal(params: {
  allBills: Bill[];
  isAdmin: boolean;
  district: string;
  tehsil: string;
  village: string;
  year: number;
  season: string;
  table: string[][];
}): Promise<{
  excel_paid: number;
  excel_unpaid: number;
  matched_paid: number;
  matched_unpaid: number;
  possible_paid: number;
  updatedBills: Bill[];
}> {
  const { allBills, isAdmin, district, tehsil, village, year, season, table } = params;
  if (table.length < 2) {
    throw new Error('File has no data rows');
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
    throw new Error("Columns 'Khata No' and 'Occupier Name' not found");
  }

  const portalMap = new Map<string, 'Paid' | 'Unpaid'>();
  let excelUnpaid = 0;
  let excelPaid = 0;

  for (const row of table.slice(1)) {
    if (row.length <= Math.max(ik, io) || !row[ik] || !row[io]) continue;
    const rawStatus =
      ist !== -1 && row.length > ist && row[ist] ? row[ist].trim().toUpperCase() : 'UNPAID';
    const key = `${norm(row[ik])}||${norm(row[io]).toLowerCase()}`;
    if (rawStatus === 'PAID') {
      portalMap.set(key, 'Paid');
      excelPaid++;
    } else if (rawStatus.includes('UNPAID')) {
      portalMap.set(key, 'Unpaid');
      excelUnpaid++;
    }
  }

  const scope = allBills.filter(
    (b) =>
      norm(b.district).toLowerCase() === norm(district).toLowerCase() &&
      norm(b.tehsil).toLowerCase() === norm(tehsil).toLowerCase() &&
      norm(b.village).toLowerCase() === norm(village).toLowerCase() &&
      Number(b.year) === Number(year) &&
      b.season.toLowerCase() === norm(season).toLowerCase()
  );

  if (scope.length === 0) {
    throw new Error('No saved bills found for selected District/Tehsil/Village/Year/Season');
  }

  const nowStr = nowStamp();
  let matchedPaid = 0;
  let matchedUnpaid = 0;
  let possible = 0;
  const updatedBills: Bill[] = [];

  for (const r of scope) {
    if (r.payment_status === 'Paid' && !isAdmin) {
      matchedPaid++;
      continue;
    }
    const key = `${norm(r.khata)}||${norm(r.owner).toLowerCase()}`;
    const st = portalMap.get(key);
    if (st === 'Paid') {
      updatedBills.push({
        ...r,
        payment_status: 'Paid',
        verification_note: 'Matched PAID in portal Excel',
        verified_at: nowStr,
        updated_at: nowStr,
      });
      matchedPaid++;
    } else if (st === 'Unpaid') {
      updatedBills.push({
        ...r,
        payment_status: 'Unpaid',
        verification_note: 'Matched UNPAID in portal Excel',
        verified_at: nowStr,
        updated_at: nowStr,
      });
      matchedUnpaid++;
    } else {
      updatedBills.push({
        ...r,
        payment_status: 'Possible Paid',
        verification_note: 'Absent from portal Unpaid list (verify manually)',
        verified_at: nowStr,
        updated_at: nowStr,
      });
      possible++;
    }
  }

  await OfflineStore.putBillsBatch(updatedBills);
  return {
    excel_paid: excelPaid,
    excel_unpaid: excelUnpaid,
    matched_paid: matchedPaid,
    matched_unpaid: matchedUnpaid,
    possible_paid: possible,
    updatedBills,
  };
}

export async function exportJsonBackupLocal(): Promise<Blob> {
  const [bills, locs, imports] = await Promise.all([
    fetchAllBillsLocal(),
    OfflineStore.getAllLocations(),
    OfflineStore.getAllImports(),
  ]);
  const payload = {
    version: 2,
    exportedAt: new Date().toISOString(),
    bills,
    locations: locs,
    imports,
  };
  return new Blob([JSON.stringify(payload)], { type: 'application/json' });
}

export async function restoreJsonBackupLocal(
  uid: string,
  file: File,
  existingPsids: Set<string>
): Promise<{ restoredBills: number; skippedDuplicates: number; addedBills: Bill[] }> {
  const text = await file.text();
  const parsed = JSON.parse(text) as {
    bills?: Partial<Bill>[];
    locations?: LocationItem[];
    imports?: ImportLog[];
  };
  if (!parsed || !Array.isArray(parsed.bills)) {
    throw new Error('Invalid JSON backup file (missing bills array)');
  }

  let restored = 0;
  let skipped = 0;
  const nowStr = nowStamp();
  const toInsert: Bill[] = [];
  const locMap = new Map<string, LocationItem>();

  for (const b of parsed.bills) {
    const psid = sanitizePsid(b.psid || b.id);
    if (!psid || !b.district || !b.tehsil || !b.village) continue;
    if (existingPsids.has(psid)) {
      skipped++;
      continue;
    }
    existingPsids.add(psid);
    const d = clip(b.district, 80);
    const t = clip(b.tehsil, 80);
    const v = clip(b.village, 120);
    const locId = makeLocationId(d, t, v);
    if (!locMap.has(locId)) {
      locMap.set(locId, { id: locId, district: d, tehsil: t, village: v, createdBy: uid });
    }
    toInsert.push({
      id: psid,
      district: d,
      tehsil: t,
      village: v,
      year: coerceYear(b.year),
      season: coerceSeason(b.season),
      khata: clip(b.khata, 60),
      owner: clip(b.owner, 160),
      father: clip(b.father, 160),
      psid,
      issue_date: clip(b.issue_date, 30),
      due_date: clip(b.due_date, 30),
      amount_before: coerceMoney(b.amount_before),
      amount_after: coerceMoney(b.amount_after),
      area: clip(b.area, 80),
      bill_number: clip(b.bill_number, 60),
      payment_status: coerceStatus(b.payment_status),
      payment_date: clip(b.payment_date, 30),
      payment_method: clip(b.payment_method, 80),
      verification_note: clip(b.verification_note, 300),
      verified_at: clip(b.verified_at, 40),
      source_pdf: clip(b.source_pdf, 200),
      source_page:
        b.source_page && Number.isInteger(Number(b.source_page)) && Number(b.source_page) >= 1
          ? Math.trunc(Number(b.source_page))
          : null,
      createdBy: uid,
      imported_at: b.imported_at || nowStr,
      updated_at: nowStr,
    });
    restored++;
  }

  if (toInsert.length > 0) {
    await OfflineStore.putBillsBatch(toInsert);
  }
  if (Array.isArray(parsed.locations)) {
    for (const l of parsed.locations) {
      if (l.district && l.tehsil) {
        const lid = l.id || makeLocationId(l.district, l.tehsil, l.village || '');
        locMap.set(lid, { ...l, id: lid });
      }
    }
  }
  if (locMap.size > 0) {
    await OfflineStore.putLocationsBatch(Array.from(locMap.values()));
  }
  if (Array.isArray(parsed.imports)) {
    for (const imp of parsed.imports) {
      if (imp.sha256 || imp.id) {
        await OfflineStore.putImportLog({ ...imp, id: imp.id || imp.sha256 });
      }
    }
  }

  return { restoredBills: restored, skippedDuplicates: skipped, addedBills: toInsert };
}
