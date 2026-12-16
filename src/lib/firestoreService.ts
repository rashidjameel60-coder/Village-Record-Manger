import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import { db, getSecondaryAuth, handleFirestoreError, OperationType } from './firebase';
import {
  extractPdfPagesBrowser,
  norm,
  parseBillPageFromGeometry,
  computeSha256Hex,
} from './pdfClientParser';
import { OfflineStore } from './offline';
import type {
  Bill,
  BillsFacets,
  FailedPageInfo,
  ImportLog,
  LocationItem,
  LocationsResponse,
  OfflineOp,
  PaymentStatus,
  ReportsData,
  User,
  UserRole,
} from '../types';

export const BOOTSTRAP_ADMIN_EMAIL = 'rashidjameel60@gmail.com';
export const FIRESTORE_QUOTA_UPGRADE_URL =
  'https://console.firebase.google.com/project/fresh-winter-rc43l/firestore/databases/ai-studio-villagerecordman-c2ea98de-2788-4b2f-a45d-5f052130b02e/data?openUpgradeDialog=true';

export class CloudQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CloudQuotaError';
  }
}

export function isQuotaExceededError(err: unknown): boolean {
  if (err instanceof CloudQuotaError) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  return (
    code === 'resource-exhausted' ||
    /quota exceeded|resource[-_ ]exhausted|free daily/i.test(msg)
  );
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `${label} timed out after ${Math.round(ms / 1000)}s (network stalled or Firestore daily quota reached).`
            )
          );
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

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

function formatTs(ts: unknown): string {
  if (ts instanceof Timestamp) {
    return ts.toDate().toISOString().slice(0, 19).replace('T', ' ');
  }
  if (typeof ts === 'string') return ts.slice(0, 19);
  return '';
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

export async function ensureUserProfile(fbUser: FirebaseUser): Promise<User> {
  const uid = fbUser.uid;
  const email = clip(fbUser.email || '', 200);
  const displayName = clip(fbUser.displayName || email.split('@')[0] || 'Member', 120);
  const isBootstrap =
    email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL && fbUser.emailVerified === true;

  const dirRef = doc(db, 'userDirectory', uid);
  const privRef = doc(db, 'userPrivate', uid);

  let dirSnap;
  try {
    dirSnap = await getDoc(dirRef);
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new CloudQuotaError(
        'Firestore daily read quota reached (50,000 reads/day on free tier). Quota resets daily at 1:00 PM PKT.'
      );
    }
    handleFirestoreError(err, OperationType.GET, `userDirectory/${uid}`);
  }

  if (!dirSnap.exists()) {
    const initialRole: UserRole = isBootstrap ? 'admin' : 'pending';
    const initialActive = isBootstrap;
    try {
      await setDoc(dirRef, {
        uid,
        displayName,
        role: initialRole,
        isActive: initialActive,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (isQuotaExceededError(err)) {
        throw new CloudQuotaError(
          'Firestore daily quota reached (free tier). Quota resets daily at 1:00 PM PKT.'
        );
      }
      handleFirestoreError(err, OperationType.CREATE, `userDirectory/${uid}`);
    }

    if (email) {
      try {
        await setDoc(privRef, {
          uid,
          email,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        if (isQuotaExceededError(err)) {
          throw new CloudQuotaError(
            'Firestore daily quota reached (free tier). Quota resets daily at 1:00 PM PKT.'
          );
        }
        handleFirestoreError(err, OperationType.CREATE, `userPrivate/${uid}`);
      }
    }

    return {
      uid,
      displayName,
      email,
      role: initialRole,
      isActive: initialActive,
    };
  }

  const data = dirSnap.data() as {
    uid: string;
    displayName: string;
    role: UserRole;
    isActive: boolean;
    createdAt?: unknown;
  };

  if (email) {
    try {
      const privSnap = await getDoc(privRef);
      if (!privSnap.exists()) {
        await setDoc(privRef, { uid, email, updatedAt: serverTimestamp() });
      }
    } catch {
      // non-fatal
    }
  }

  return {
    uid: data.uid,
    displayName: data.displayName || displayName,
    email,
    role: isBootstrap ? 'admin' : data.role,
    isActive: isBootstrap ? true : Boolean(data.isActive),
    createdAt: formatTs(data.createdAt),
  };
}

export async function seedDefaultLocationsIfEmpty(
  uid: string,
  canWrite: boolean
): Promise<void> {
  if (!canWrite) return;
  try {
    const snap = await getDocs(query(collection(db, 'locations'), limit(1)));
    if (!snap.empty) return;

    const batch = writeBatch(db);
    for (const [district, tehsils] of Object.entries(DEFAULT_DISTRICTS)) {
      for (const tehsil of tehsils) {
        const locId = makeLocationId(district, tehsil, '');
        batch.set(doc(db, 'locations', locId), {
          district: clip(district, 80),
          tehsil: clip(tehsil, 80),
          village: '',
          createdBy: uid,
          createdAt: serverTimestamp(),
        });
      }
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'locations');
  }
}

export async function fetchLocationsFromCloud(allBills: Bill[]): Promise<LocationsResponse> {
  let snap;
  try {
    snap = await getDocs(query(collection(db, 'locations'), limit(2000)));
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new CloudQuotaError('Firestore daily read quota reached.');
    }
    handleFirestoreError(err, OperationType.LIST, 'locations');
  }

  const locs: LocationItem[] = snap.docs
    .map((d) => {
      const x = d.data() as {
        district: string;
        tehsil: string;
        village: string;
        createdBy: string;
      };
      return {
        id: d.id,
        district: x.district || '',
        tehsil: x.tehsil || '',
        village: x.village || '',
        createdBy: x.createdBy || '',
      };
    })
    .sort((a, b) =>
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
  }

  return {
    districts,
    locations: locs,
    bill_villages: Array.from(bvMap.values()),
  };
}

export async function addLocationCloud(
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
  const ref = doc(db, 'locations', locId);
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) return;
    await setDoc(ref, {
      district: d,
      tehsil: t,
      village: v,
      createdBy: uid,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `locations/${locId}`);
  }
}

function docToBill(id: string, x: Record<string, unknown>): Bill {
  return {
    id,
    district: String(x.district || ''),
    tehsil: String(x.tehsil || ''),
    village: String(x.village || ''),
    year: x.year != null ? Number(x.year) : null,
    season: String(x.season || ''),
    khata: String(x.khata || ''),
    owner: String(x.owner || ''),
    father: String(x.father || ''),
    psid: String(x.psid || id),
    issue_date: String(x.issue_date || ''),
    due_date: String(x.due_date || ''),
    amount_before: x.amount_before != null ? Number(x.amount_before) : null,
    amount_after: x.amount_after != null ? Number(x.amount_after) : null,
    area: String(x.area || ''),
    bill_number: String(x.bill_number || ''),
    payment_status: coerceStatus(x.payment_status),
    payment_date: String(x.payment_date || ''),
    payment_method: String(x.payment_method || ''),
    verification_note: String(x.verification_note || ''),
    verified_at: String(x.verified_at || ''),
    source_pdf: String(x.source_pdf || ''),
    source_page: x.source_page != null ? Number(x.source_page) : null,
    createdBy: String(x.createdBy || ''),
    imported_at: formatTs(x.importedAt),
    updated_at: formatTs(x.updatedAt),
  };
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

export async function fetchAllBillsCloud(): Promise<Bill[]> {
  const rows: Bill[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  const PAGE_SIZE = 5000;

  try {
    for (let page = 0; page < 15; page++) {
      const q: Query<DocumentData> = cursor
        ? query(collection(db, 'bills'), orderBy(documentId()), startAfter(cursor), limit(PAGE_SIZE))
        : query(collection(db, 'bills'), orderBy(documentId()), limit(PAGE_SIZE));
      const snap: QuerySnapshot<DocumentData> = await withTimeout(
        getDocs(q),
        30000,
        'Loading bills'
      );
      for (const d of snap.docs) {
        rows.push(docToBill(d.id, d.data() as Record<string, unknown>));
      }
      if (snap.docs.length < PAGE_SIZE) break;
      cursor = snap.docs[snap.docs.length - 1];
    }
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new CloudQuotaError(
        'Firestore daily read quota reached (50,000 reads/day on free plan). Using local cached records if available.'
      );
    }
    handleFirestoreError(err, OperationType.LIST, 'bills');
  }

  return sortBillsList(rows);
}

export async function fetchUpdatedBillsCloud(sinceMs: number): Promise<Bill[]> {
  const safeSince = Timestamp.fromMillis(Math.max(0, sinceMs - 120_000));
  try {
    const snap = await withTimeout(
      getDocs(query(collection(db, 'bills'), where('updatedAt', '>', safeSince), limit(5000))),
      20000,
      'Syncing recent updates'
    );
    return snap.docs.map((d) => docToBill(d.id, d.data() as Record<string, unknown>));
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new CloudQuotaError(
        'Firestore daily read quota reached. Showing locally cached records.'
      );
    }
    handleFirestoreError(err, OperationType.LIST, 'bills');
  }
}

export async function fetchCloudBillCount(): Promise<number | null> {
  try {
    const snap = await withTimeout(
      getCountFromServer(collection(db, 'bills')),
      12000,
      'Counting cloud records'
    );
    return snap.data().count;
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new CloudQuotaError(
        'Firestore daily read quota reached (50,000 reads/day on free tier).'
      );
    }
    return null;
  }
}

export async function fetchRecentBillsCloud(maxDocs = 1500): Promise<Bill[]> {
  try {
    const snap = await withTimeout(
      getDocs(query(collection(db, 'bills'), orderBy('updatedAt', 'desc'), limit(maxDocs))),
      25000,
      'Loading recent bills'
    );
    return sortBillsList(snap.docs.map((d) => docToBill(d.id, d.data() as Record<string, unknown>)));
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new CloudQuotaError(
        'Firestore daily read quota reached. Showing locally cached records.'
      );
    }
    handleFirestoreError(err, OperationType.LIST, 'bills');
  }
}

export async function fetchVillageBillsCloud(village: string): Promise<Bill[]> {
  const cleanVillage = clip(village, 120);
  if (!cleanVillage) return [];
  try {
    const snap = await withTimeout(
      getDocs(query(collection(db, 'bills'), where('village', '==', cleanVillage), limit(5000))),
      25000,
      `Loading ${cleanVillage}`
    );
    return sortBillsList(snap.docs.map((d) => docToBill(d.id, d.data() as Record<string, unknown>)));
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new CloudQuotaError(
        'Firestore daily read quota reached. Try again after daily reset (1:00 PM PKT).'
      );
    }
    handleFirestoreError(err, OperationType.LIST, 'bills');
  }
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

export async function createOrUpdateBillCloud(
  uid: string,
  data: Partial<Bill>,
  existingId?: string
): Promise<void> {
  const psid = sanitizePsid(existingId || data.psid);
  if (!psid) throw new Error('PSID is required (digits/letters/hyphens only)');

  const district = clip(data.district, 80);
  const tehsil = clip(data.tehsil, 80);
  const village = clip(data.village, 120);
  if (!district || !tehsil || !village) {
    throw new Error('District, Tehsil, and Village are required');
  }

  const ref = doc(db, 'bills', psid);

  if (existingId) {
    try {
      await updateDoc(ref, {
        district,
        tehsil,
        village,
        year: coerceYear(data.year),
        season: coerceSeason(data.season),
        khata: clip(data.khata, 60),
        owner: clip(data.owner, 160),
        father: clip(data.father, 160),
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
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `bills/${psid}`);
    }
    return;
  }

  try {
    const existsSnap = await getDoc(ref);
    if (existsSnap.exists()) {
      throw new Error(`Duplicate PSID already exists (${psid})`);
    }
    await setDoc(ref, {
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
      source_pdf: clip(data.source_pdf, 200),
      source_page:
        data.source_page && Number.isInteger(Number(data.source_page)) && Number(data.source_page) >= 1
          ? Math.trunc(Number(data.source_page))
          : null,
      createdBy: uid,
      importedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await addLocationCloud(uid, district, tehsil, village);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Duplicate PSID')) throw err;
    handleFirestoreError(err, OperationType.CREATE, `bills/${psid}`);
  }
}

export async function bulkDeleteBillsCloud(ids: string[]): Promise<void> {
  const unique = Array.from(new Set(ids)).filter(Boolean);
  for (let i = 0; i < unique.length; i += 350) {
    const chunk = unique.slice(i, i + 350);
    const batch = writeBatch(db);
    for (const id of chunk) {
      batch.delete(doc(db, 'bills', id));
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, 'bills');
    }
  }
}

export async function syncOfflineOpsCloud(
  uid: string,
  ops: OfflineOp[]
): Promise<{ applied: number }> {
  let applied = 0;
  for (const op of ops) {
    if (op.action === 'delete' && op.id) {
      try {
        await deleteDoc(doc(db, 'bills', op.id));
        applied++;
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `bills/${op.id}`);
      }
    } else if (op.action === 'update' && op.id && op.data) {
      await createOrUpdateBillCloud(uid, op.data, op.id);
      applied++;
    } else if (op.action === 'create' && op.data) {
      try {
        await createOrUpdateBillCloud(uid, op.data);
        applied++;
      } catch (err) {
        if (!(err instanceof Error && err.message.startsWith('Duplicate PSID'))) {
          throw err;
        }
      }
    }
  }
  return { applied };
}

export async function importPdfClientSide(params: {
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

  const importRef = doc(db, 'imports', sha);
  let oldSnap;
  try {
    oldSnap = await withTimeout(getDoc(importRef), 20000, `Checking ${safeName}`);
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new CloudQuotaError(
        'Firestore daily quota reached (free tier). Wait for daily reset or upgrade to Blaze.'
      );
    }
    handleFirestoreError(err, OperationType.GET, `imports/${sha}`);
  }

  if (oldSnap.exists() && !allowReimport) {
    const oldData = oldSnap.data() as {
      filename?: string;
      village?: string;
      importedAt?: unknown;
    };
    if (skipAlreadyImported) {
      return {
        filename: oldData.filename || safeName,
        village: oldData.village || file.name.replace(/\.pdf$/i, '').trim(),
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
      `This exact PDF (${oldData.filename || file.name}) was already imported at ${formatTs(
        oldData.importedAt
      )}. Check 'Retry failed pages' to re-scan without duplicating PSIDs.`
    );
  }

  // Save raw PDF locally in IndexedDB concurrently (capped with 4s timeout so storage limits never stall upload)
  const blobSavePromise = withTimeout(OfflineStore.putPdfBlob(sha, rawBuffer), 4000, 'Local cache').catch(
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

  const toWrite: { psid: string; payload: Record<string, unknown>; bill: Bill }[] = [];
  const seenInFile = new Set<string>();
  const nowStr = new Date().toISOString().slice(0, 19).replace('T', ' ');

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

      const bDistrict = clip(parsed.district || district, 80);
      const bTehsil = clip(parsed.tehsil || tehsil, 80);
      const bVillage = clip(parsed.village || village, 120);
      const bYear = coerceYear(parsed.year);
      const bSeason = coerceSeason(parsed.season);
      const bKhata = clip(parsed.khata, 60);
      const bOwner = clip(parsed.owner, 160);
      const bFather = clip(parsed.father, 160);
      const bIssue = clip(parsed.issue_date, 30);
      const bDue = clip(parsed.due_date, 30);
      const bBefore = coerceMoney(parsed.amount_before);
      const bAfter = coerceMoney(parsed.amount_after);
      const bArea = clip(parsed.area, 80);
      const bBillNo = clip(parsed.bill_number, 60);
      const bPage = Math.trunc(p.pageNumber);

      toWrite.push({
        psid,
        payload: {
          district: bDistrict,
          tehsil: bTehsil,
          village: bVillage,
          year: bYear,
          season: bSeason,
          khata: bKhata,
          owner: bOwner,
          father: bFather,
          psid,
          issue_date: bIssue,
          due_date: bDue,
          amount_before: bBefore,
          amount_after: bAfter,
          area: bArea,
          bill_number: bBillNo,
          payment_status: 'Unverified',
          payment_date: '',
          payment_method: '',
          verification_note: '',
          verified_at: '',
          source_pdf: sha,
          source_page: bPage,
          createdBy: uid,
          importedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        bill: {
          id: psid,
          district: bDistrict,
          tehsil: bTehsil,
          village: bVillage,
          year: bYear,
          season: bSeason,
          khata: bKhata,
          owner: bOwner,
          father: bFather,
          psid,
          issue_date: bIssue,
          due_date: bDue,
          amount_before: bBefore,
          amount_after: bAfter,
          area: bArea,
          bill_number: bBillNo,
          payment_status: 'Unverified',
          payment_date: '',
          payment_method: '',
          verification_note: '',
          verified_at: '',
          source_pdf: sha,
          source_page: bPage,
          createdBy: uid,
          imported_at: nowStr,
          updated_at: nowStr,
        },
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

  const BATCH_SIZE = 400;
  const PARALLEL_BATCHES = 2;
  const chunks: { psid: string; payload: Record<string, unknown>; bill: Bill }[][] = [];
  for (let i = 0; i < toWrite.length; i += BATCH_SIZE) {
    chunks.push(toWrite.slice(i, i + BATCH_SIZE));
  }

  const savedBills: Bill[] = [];
  let savedCount = 0;
  for (let c = 0; c < chunks.length; c += PARALLEL_BATCHES) {
    const wave = chunks.slice(c, c + PARALLEL_BATCHES);
    const waveSize = wave.reduce((acc, ch) => acc + ch.length, 0);
    onProgress?.(`Saving to cloud (${savedCount + waveSize} / ${toWrite.length})...`);
    try {
      await withTimeout(
        Promise.all(
          wave.map((chunk) => {
            const batch = writeBatch(db);
            for (const item of chunk) {
              batch.set(doc(db, 'bills', item.psid), item.payload);
            }
            return batch.commit();
          })
        ),
        45000,
        `Saving ${safeName}`
      );
      for (const chunk of wave) {
        for (const item of chunk) savedBills.push(item.bill);
      }
      savedCount += waveSize;
    } catch (err) {
      if (isQuotaExceededError(err)) {
        throw new CloudQuotaError(
          'Firestore daily free-tier write limit (40,000 writes/day) reached. Remaining files paused safely.'
        );
      }
      if (err instanceof Error && err.message.includes('timed out')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.CREATE, 'bills');
    }
  }

  const locKey = `${district.toLowerCase()}|${tehsil.toLowerCase()}|${village.toLowerCase()}`;
  const addLocPromise =
    knownLocationKeys && knownLocationKeys.has(locKey)
      ? Promise.resolve()
      : withTimeout(addLocationCloud(uid, district, tehsil, village), 20000, 'Saving location').then(
          () => {
            knownLocationKeys?.add(locKey);
          }
        );

  const writeLogPromise = (async () => {
    try {
      if (oldSnap.exists()) {
        const prevAdded = Number((oldSnap.data() as { added?: number }).added || 0);
        await withTimeout(
          updateDoc(importRef, {
            added: prevAdded + added,
            duplicates,
            errors,
            pages,
            importedByName: clip(userName, 120),
            importedAt: serverTimestamp(),
          }),
          20000,
          'Updating import log'
        );
      } else {
        await withTimeout(
          setDoc(importRef, {
            sha256: sha,
            filename: safeName,
            district,
            tehsil,
            village,
            importedByUid: uid,
            importedByName: clip(userName, 120),
            importedAt: serverTimestamp(),
            pages,
            added,
            duplicates,
            errors,
          }),
          20000,
          'Saving import log'
        );
      }
    } catch (err) {
      if (isQuotaExceededError(err)) {
        throw new CloudQuotaError(
          'Firestore daily free-tier write limit reached while saving import log.'
        );
      }
      if (err instanceof Error && err.message.includes('timed out')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `imports/${sha}`);
    }
  })();

  await Promise.all([addLocPromise, writeLogPromise, blobSavePromise]);

  return {
    filename: safeName,
    village,
    pages,
    added,
    duplicates,
    errors,
    failed_pages: failedPages,
    addedBills: savedBills,
  };
}

export async function fetchImportsCloud(): Promise<ImportLog[]> {
  let snap;
  try {
    snap = await getDocs(
      query(collection(db, 'imports'), orderBy('importedAt', 'desc'), limit(30))
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'imports');
  }

  return snap.docs.map((d) => {
    const x = d.data() as Record<string, unknown>;
    return {
      id: d.id,
      sha256: String(x.sha256 || d.id),
      filename: String(x.filename || ''),
      district: String(x.district || ''),
      tehsil: String(x.tehsil || ''),
      village: String(x.village || ''),
      imported_by: String(x.importedByName || ''),
      importedByUid: String(x.importedByUid || ''),
      imported_at: formatTs(x.importedAt),
      pages: Number(x.pages || 0),
      added: Number(x.added || 0),
      duplicates: Number(x.duplicates || 0),
      errors: Number(x.errors || 0),
    };
  });
}

export async function updatePaymentManualCloud(params: {
  id: string;
  payment_status: PaymentStatus;
  payment_date: string;
  payment_method: string;
  operatorName: string;
}): Promise<void> {
  const nowStr = new Date().toISOString().slice(0, 19);
  const ref = doc(db, 'bills', params.id);
  try {
    await updateDoc(ref, {
      payment_status: coerceStatus(params.payment_status),
      payment_date: clip(params.payment_date, 30),
      payment_method: clip(params.payment_method, 80),
      verification_note: clip(`Manual portal verification by ${params.operatorName}`, 300),
      verified_at: nowStr,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `bills/${params.id}`);
  }
}

export async function checkPaymentsBatchCloud(params: {
  selectedBills: Bill[];
  isAdmin: boolean;
}): Promise<{
  checked: number;
  paid: number;
  unpaid: number;
  failed: number;
  message: string;
}> {
  let apiUrl = '';
  let timeoutSec = 12;
  if (params.isAdmin) {
    try {
      const s = await getDoc(doc(db, 'settings', 'app'));
      if (s.exists()) {
        const d = s.data() as { eabiana_api_url?: string; eabiana_api_timeout?: string };
        apiUrl = String(d.eabiana_api_url || '').trim();
        timeoutSec = Math.min(Math.max(Number(d.eabiana_api_timeout || 12), 2), 60);
      }
    } catch {
      // ignore
    }
  }

  const targets = params.selectedBills.filter((b) => b.payment_status !== 'Paid').slice(0, 200);
  if (targets.length === 0) {
    return { checked: 0, paid: 0, unpaid: 0, failed: 0, message: 'No unpaid records selected' };
  }

  const nowStr = new Date().toISOString().slice(0, 19);

  if (!apiUrl) {
    for (let i = 0; i < targets.length; i += 350) {
      const chunk = targets.slice(i, i + 350);
      const batch = writeBatch(db);
      for (const b of chunk) {
        batch.update(doc(db, 'bills', b.id), {
          payment_status: 'Verification Failed',
          verification_note: 'No official public e-Abiana API available',
          verified_at: nowStr,
          updatedAt: serverTimestamp(),
        });
      }
      try {
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, 'bills');
      }
    }
    return {
      checked: targets.length,
      paid: 0,
      unpaid: 0,
      failed: targets.length,
      message:
        'No official e-Abiana verification API is configured. Unverified rows marked as Verification Failed; verify on e-Abiana portal or upload FORM-2 Excel.',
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
        await updateDoc(doc(db, 'bills', b.id), {
          payment_status: 'Paid',
          payment_date: clip(payload.payment_date || '', 30),
          payment_method: clip(payload.payment_method || payload.channel || '', 80),
          verification_note: 'Verified via authorized API',
          verified_at: nowStr,
          updatedAt: serverTimestamp(),
        });
        paid++;
      } else if (rawStatus === 'UNPAID') {
        await updateDoc(doc(db, 'bills', b.id), {
          payment_status: 'Unpaid',
          payment_date: '',
          payment_method: '',
          verification_note: 'Verified via authorized API',
          verified_at: nowStr,
          updatedAt: serverTimestamp(),
        });
        unpaid++;
      } else {
        throw new Error(`Unexpected status: ${rawStatus || 'empty'}`);
      }
    } catch (err) {
      failed++;
      await updateDoc(doc(db, 'bills', b.id), {
        payment_status: 'Verification Failed',
        verification_note: clip(err instanceof Error ? err.message : String(err), 300),
        verified_at: nowStr,
        updatedAt: serverTimestamp(),
      });
    }
  }

  return {
    checked: targets.length,
    paid,
    unpaid,
    failed,
    message: 'API verification complete',
  };
}

export async function reconcilePortalTableCloud(params: {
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

  const nowStr = new Date().toISOString().slice(0, 19);
  let matchedPaid = 0;
  let matchedUnpaid = 0;
  let possible = 0;

  const updates: { id: string; payment_status: PaymentStatus; note: string }[] = [];

  for (const r of scope) {
    if (r.payment_status === 'Paid' && !isAdmin) {
      matchedPaid++;
      continue;
    }
    const key = `${norm(r.khata)}||${norm(r.owner).toLowerCase()}`;
    const st = portalMap.get(key);
    if (st === 'Paid') {
      updates.push({ id: r.id, payment_status: 'Paid', note: 'Matched PAID in portal Excel' });
      matchedPaid++;
    } else if (st === 'Unpaid') {
      updates.push({ id: r.id, payment_status: 'Unpaid', note: 'Matched UNPAID in portal Excel' });
      matchedUnpaid++;
    } else {
      updates.push({
        id: r.id,
        payment_status: 'Possible Paid',
        note: 'Absent from portal Unpaid list (verify manually)',
      });
      possible++;
    }
  }

  for (let i = 0; i < updates.length; i += 350) {
    const chunk = updates.slice(i, i + 350);
    const batch = writeBatch(db);
    for (const u of chunk) {
      batch.update(doc(db, 'bills', u.id), {
        payment_status: u.payment_status,
        verification_note: u.note,
        verified_at: nowStr,
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'bills');
    }
  }

  return {
    excel_paid: excelPaid,
    excel_unpaid: excelUnpaid,
    matched_paid: matchedPaid,
    matched_unpaid: matchedUnpaid,
    possible_paid: possible,
  };
}

export async function fetchUsersAdminCloud(): Promise<User[]> {
  try {
    const [dirSnap, privSnap] = await Promise.all([
      getDocs(query(collection(db, 'userDirectory'), limit(200))),
      getDocs(query(collection(db, 'userPrivate'), limit(200))),
    ]);
    const emailMap = new Map<string, string>();
    for (const d of privSnap.docs) {
      const p = d.data() as { email?: string };
      if (p.email) emailMap.set(d.id, p.email);
    }
    return dirSnap.docs.map((d) => {
      const x = d.data() as {
        uid: string;
        displayName: string;
        role: UserRole;
        isActive: boolean;
        createdAt?: unknown;
      };
      return {
        uid: d.id,
        displayName: x.displayName || '',
        email: emailMap.get(d.id) || '',
        role: x.role || 'pending',
        isActive: Boolean(x.isActive),
        createdAt: formatTs(x.createdAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'userDirectory');
  }
}

export async function updateUserAdminCloud(
  targetUid: string,
  updates: { role?: UserRole; isActive?: boolean; displayName?: string }
): Promise<void> {
  try {
    await updateDoc(doc(db, 'userDirectory', targetUid), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `userDirectory/${targetUid}`);
  }
}

export function mapFirebaseAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  switch (code) {
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet in Firebase Console (Authentication → Sign-in method → Email/Password).';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Invalid email or password.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a minute and try again.';
    default:
      return err instanceof Error ? err.message : 'Authentication request failed.';
  }
}

export async function createUserAdminCloud(params: {
  displayName: string;
  email: string;
  password: string;
  role: Exclude<UserRole, 'pending'>;
}): Promise<{ user: User; verificationSent: boolean }> {
  const safeName = clip(params.displayName, 120);
  const safeEmail = clip(params.email, 200).toLowerCase();
  const password = params.password;
  const role: Exclude<UserRole, 'pending'> =
    params.role === 'admin' || params.role === 'operator' || params.role === 'viewer'
      ? params.role
      : 'viewer';

  if (!safeName) throw new Error('Full name is required');
  if (!safeEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeEmail)) {
    throw new Error('Valid email address is required');
  }
  if (!password || password.length < 6) {
    throw new Error('Password must be at least 6 characters');
  }

  const secondaryAuth = getSecondaryAuth();
  let newUid = '';
  let verificationSent = false;

  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, safeEmail, password);
    newUid = cred.user.uid;
    await updateProfile(cred.user, { displayName: safeName }).catch(() => {});
    try {
      await sendEmailVerification(cred.user);
      verificationSent = true;
    } catch {
      verificationSent = false;
    }
  } catch (err) {
    throw new Error(mapFirebaseAuthError(err));
  } finally {
    await signOut(secondaryAuth).catch(() => {});
  }

  try {
    await setDoc(doc(db, 'userDirectory', newUid), {
      uid: newUid,
      displayName: safeName,
      role,
      isActive: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `userDirectory/${newUid}`);
  }

  try {
    await setDoc(doc(db, 'userPrivate', newUid), {
      uid: newUid,
      email: safeEmail,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `userPrivate/${newUid}`);
  }

  return {
    user: {
      uid: newUid,
      displayName: safeName,
      email: safeEmail,
      role,
      isActive: true,
    },
    verificationSent,
  };
}

export async function deleteUserAdminCloud(targetUid: string): Promise<void> {
  try {
    await Promise.all([
      deleteDoc(doc(db, 'userDirectory', targetUid)),
      deleteDoc(doc(db, 'userPrivate', targetUid)),
    ]);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `userDirectory/${targetUid}`);
  }
}

export async function fetchAppSettingsCloud(): Promise<{
  eabiana_api_url: string;
  eabiana_api_timeout: string;
}> {
  try {
    const snap = await getDoc(doc(db, 'settings', 'app'));
    if (!snap.exists()) {
      return { eabiana_api_url: '', eabiana_api_timeout: '12' };
    }
    const d = snap.data() as { eabiana_api_url?: string; eabiana_api_timeout?: string };
    return {
      eabiana_api_url: d.eabiana_api_url || '',
      eabiana_api_timeout: d.eabiana_api_timeout || '12',
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'settings/app');
  }
}

export async function saveAppSettingsCloud(
  uid: string,
  apiUrl: string,
  timeoutSec: string
): Promise<void> {
  const url = clip(apiUrl, 300);
  if (url && !/^https:\/\//i.test(url)) {
    throw new Error('Authorized API URL must start with https://');
  }
  try {
    await setDoc(doc(db, 'settings', 'app'), {
      eabiana_api_url: url,
      eabiana_api_timeout: clip(timeoutSec || '12', 10),
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings/app');
  }
}

export function buildLocalJsonBackupBlob(
  bills: Bill[],
  locations: LocationItem[],
  imports: ImportLog[]
): Blob {
  const payload = {
    version: 2,
    exportedAt: new Date().toISOString(),
    bills,
    locations,
    imports,
  };
  return new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
}

export async function exportJsonBackupCloud(): Promise<Blob> {
  const [bills, locs, imports] = await Promise.all([
    fetchAllBillsCloud(),
    fetchLocationsFromCloud([]),
    fetchImportsCloud(),
  ]);
  return buildLocalJsonBackupBlob(bills, locs.locations, imports);
}

export async function restoreJsonBackupCloud(
  uid: string,
  file: File,
  existingPsids: Set<string>
): Promise<{ restoredBills: number; skippedDuplicates: number }> {
  const text = await file.text();
  const parsed = JSON.parse(text) as { bills?: Partial<Bill>[] };
  if (!parsed || !Array.isArray(parsed.bills)) {
    throw new Error('Invalid JSON backup file (missing bills array)');
  }

  let restored = 0;
  let skipped = 0;
  const toInsert: { psid: string; payload: Record<string, unknown> }[] = [];

  for (const b of parsed.bills) {
    const psid = sanitizePsid(b.psid || b.id);
    if (!psid || !b.district || !b.tehsil || !b.village) continue;
    if (existingPsids.has(psid)) {
      skipped++;
      continue;
    }
    existingPsids.add(psid);
    toInsert.push({
      psid,
      payload: {
        district: clip(b.district, 80),
        tehsil: clip(b.tehsil, 80),
        village: clip(b.village, 120),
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
        importedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
    restored++;
  }

  for (let i = 0; i < toInsert.length; i += 350) {
    const chunk = toInsert.slice(i, i + 350);
    const batch = writeBatch(db);
    for (const item of chunk) {
      batch.set(doc(db, 'bills', item.psid), item.payload);
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'bills');
    }
  }

  return { restoredBills: restored, skippedDuplicates: skipped };
}
