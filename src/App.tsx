import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  FileUp,
  Filter,
  Globe,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react';
import { I18N, type LangCode } from './lib/i18n';
import { OfflineStore } from './lib/offline';
import { inspectPdfMetadata, type PdfInspectResult } from './lib/pdfInspect';
import { auth, googleProvider, testConnection } from './lib/firebase';
import { extractSinglePageFromBuffer } from './lib/pdfClientParser';
import { buildExcelBlob, buildPdfBlob, parsePortalTable } from './lib/excelClient';
import {
  addLocationCloud,
  buildLocalJsonBackupBlob,
  bulkDeleteBillsCloud,
  checkPaymentsBatchCloud,
  CloudQuotaError,
  computeFacets,
  computeReportsFromBills,
  createOrUpdateBillCloud,
  createUserAdminCloud,
  deleteUserAdminCloud,
  ensureUserProfile,
  exportJsonBackupCloud,
  fetchAllBillsCloud,
  fetchAppSettingsCloud,
  fetchCloudBillCount,
  fetchImportsCloud,
  fetchLocationsFromCloud,
  fetchRecentBillsCloud,
  fetchUpdatedBillsCloud,
  fetchUsersAdminCloud,
  fetchVillageBillsCloud,
  filterBillsLocal,
  FIRESTORE_QUOTA_UPGRADE_URL,
  importPdfClientSide,
  isQuotaExceededError,
  mapFirebaseAuthError,
  reconcilePortalTableCloud,
  restoreJsonBackupCloud,
  saveAppSettingsCloud,
  seedDefaultLocationsIfEmpty,
  sortBillsList,
  syncOfflineOpsCloud,
  updatePaymentManualCloud,
  updateUserAdminCloud,
} from './lib/firestoreService';
import type {
  Bill,
  BillsFacets,
  FailedPageInfo,
  ImportLog,
  LocationsResponse,
  PaymentStatus,
  ReportsData,
  User,
  UserRole,
} from './types';
import { BillModal } from './components/BillModal';
import { OriginalPdfModal } from './components/OriginalPdfModal';
import { ManualPaymentModal } from './components/ManualPaymentModal';

type TabKey = 'dashboard' | 'records' | 'import' | 'reports' | 'payments' | 'admin';

interface ToastMessage {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

function StatusCell({ status }: { status: PaymentStatus }) {
  if (status === 'Paid') {
    return (
      <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        Paid
      </span>
    );
  }
  if (status === 'Unpaid') {
    return (
      <span className="inline-flex items-center gap-1.5 font-medium text-red-700 whitespace-nowrap">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        Unpaid
      </span>
    );
  }
  if (status === 'Verification Failed' || status === 'Possible Paid') {
    return (
      <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 whitespace-nowrap">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        {status}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 font-medium text-slate-600 whitespace-nowrap">
      <Clock className="h-3.5 w-3.5 shrink-0" />
      {status}
    </span>
  );
}

function BrandEmblem({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 128 128" className={className} aria-hidden="true">
      <rect width="128" height="128" rx="24" fill="#14532d" />
      <path
        d="M64 24C44 48 34 64 34 80a30 30 0 0 0 60 0c0-16-10-32-30-56z"
        fill="#34d399"
      />
      <path
        d="M48 82h32M54 94h20"
        stroke="#064e3b"
        strokeWidth="6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function downloadBlob(blob: Blob, filename: string) {
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
}

export default function App() {
  const [lang, setLang] = useState<LangCode>(() => {
    const saved = localStorage.getItem('vrm_lang');
    return saved === 'en' ? 'en' : 'ur';
  });
  const t = I18N[lang];

  // Firebase Auth state
  const [user, setUser] = useState<User | null>(null);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [loginError, setLoginError] = useState('');
  const [loginNotice, setLoginNotice] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Navigation & network
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [queueCount, setQueueCount] = useState(0);

  // Toast & confirmation modal
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  const pushToast = useCallback((kind: ToastMessage['kind'], text: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 5000);
  }, []);

  // Core data state
  const [locations, setLocations] = useState<LocationsResponse>({
    districts: {},
    locations: [],
    bill_villages: [],
  });
  const [allBills, setAllBills] = useState<Bill[]>([]);
  const [billsLoading, setBillsLoading] = useState(false);
  const [cloudBillTotal, setCloudBillTotal] = useState<number | null>(null);
  const [partialCacheMode, setPartialCacheMode] = useState(false);
  const [cloudQuotaBanner, setCloudQuotaBanner] = useState('');
  const [cloudVillagePick, setCloudVillagePick] = useState('');
  const [loadingVillage, setLoadingVillage] = useState(false);
  const [recordsDisplayLimit, setRecordsDisplayLimit] = useState(250);
  const [payDisplayLimit, setPayDisplayLimit] = useState(250);
  const [importHistory, setImportHistory] = useState<ImportLog[]>([]);

  // Records filters
  const [fDistricts, setFDistricts] = useState<string[]>([]);
  const [fTehsils, setFTehsils] = useState<string[]>([]);
  const [fVillages, setFVillages] = useState<string[]>([]);
  const [fYears, setFYears] = useState<string[]>([]);
  const [fSeasons, setFSeasons] = useState<string[]>([]);
  const [fStatuses, setFStatuses] = useState<string[]>([]);
  const [fKhata, setFKhata] = useState('');
  const [fOwner, setFOwner] = useState('');
  const [fFather, setFFather] = useState('');
  const [fPsid, setFPsid] = useState('');
  const [selectedBillIds, setSelectedBillIds] = useState<string[]>([]);

  // Modals
  const [billModalOpen, setBillModalOpen] = useState(false);
  const [billModalInitial, setBillModalInitial] = useState<Partial<Bill> | null>(null);
  const [pdfModalUrl, setPdfModalUrl] = useState<string | null>(null);
  const [pdfModalPsid, setPdfModalPsid] = useState('');
  const [manualPayBill, setManualPayBill] = useState<Bill | null>(null);

  // PDF Import state (supports single or multi-PDF batch upload)
  const [impDistrict, setImpDistrict] = useState('');
  const [impTehsil, setImpTehsil] = useState('');
  const [impVillage, setImpVillage] = useState('');
  const [impReimport, setImpReimport] = useState(false);
  const [impFiles, setImpFiles] = useState<File[]>([]);
  const [impDetecting, setImpDetecting] = useState(false);
  const [impDetected, setImpDetected] = useState<PdfInspectResult | null>(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [importLiveStats, setImportLiveStats] = useState<{
    done: number;
    total: number;
    added: number;
    skipped: number;
    errors: number;
  } | null>(null);
  const [importQuotaNotice, setImportQuotaNotice] = useState('');
  const [importSummary, setImportSummary] = useState<{
    filename: string;
    pages: number;
    added: number;
    duplicates: number;
    errors: number;
    skippedFiles?: number;
    stoppedEarly?: boolean;
    failed_pages: (FailedPageInfo & { filename?: string; village?: string })[];
    files?: {
      filename: string;
      village: string;
      pages: number;
      added: number;
      duplicates: number;
      errors: number;
      status: 'ok' | 'skipped' | 'error';
      message?: string;
    }[];
  } | null>(null);
  const impFileInputRef = useRef<HTMLInputElement | null>(null);
  const stopImportRef = useRef(false);

  // Payments tab state
  const [selectedPayIds, setSelectedPayIds] = useState<string[]>([]);
  const [payNotice, setPayNotice] = useState('');
  const [checkingPayments, setCheckingPayments] = useState(false);
  const [recDistrict, setRecDistrict] = useState('Sahiwal');
  const [recTehsil, setRecTehsil] = useState('Sahiwal');
  const [recVillage, setRecVillage] = useState('');
  const [recYear, setRecYear] = useState(String(new Date().getFullYear()));
  const [recSeason, setRecSeason] = useState('Kharif');
  const [recFile, setRecFile] = useState<File | null>(null);
  const [recResult, setRecResult] = useState('');
  const [reconciling, setReconciling] = useState(false);

  // Admin tab state
  const [locDistrict, setLocDistrict] = useState('');
  const [locTehsil, setLocTehsil] = useState('');
  const [locVillage, setLocVillage] = useState('');
  const [cfgUrl, setCfgUrl] = useState('');
  const [cfgTimeout, setCfgTimeout] = useState('12');
  const [usersList, setUsersList] = useState<User[]>([]);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<Exclude<UserRole, 'pending'>>('operator');
  const [showNewUserPassword, setShowNewUserPassword] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);
  const [createUserNotice, setCreateUserNotice] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoring, setRestoring] = useState(false);

  const langRef = useRef<LangCode>(lang);
  // Sync language direction
  useEffect(() => {
    langRef.current = lang;
    document.body.dir = lang === 'ur' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
    localStorage.setItem('vrm_lang', lang);
  }, [lang]);

  const refreshQueueCount = useCallback(async () => {
    const q = await OfflineStore.getQueue();
    setQueueCount(q.length);
  }, []);

  // Firebase connection test + Auth state listener
  useEffect(() => {
    testConnection();
    refreshQueueCount();

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setUser(null);
        setUnverifiedEmail(null);
        setAuthLoading(false);
        return;
      }
      if (!fbUser.emailVerified) {
        setUser(null);
        setUnverifiedEmail(fbUser.email || 'user');
        setAuthLoading(false);
        return;
      }
      setUnverifiedEmail(null);
      try {
        const profile = await ensureUserProfile(fbUser);
        setUser(profile);
        setCloudQuotaBanner('');
        await OfflineStore.setMeta('user', profile);
      } catch (err) {
        const cached = await OfflineStore.getMeta<User>('user');
        const quotaHit = isQuotaExceededError(err);
        if ((!navigator.onLine || quotaHit) && cached && cached.uid === fbUser.uid) {
          setUser(cached);
          if (quotaHit) {
            setCloudQuotaBanner(
              langRef.current === 'ur'
                ? 'آج کے لیے کلاؤڈ کی مفت یومیہ حد پوری ہو چکی ہے — آپ کے براؤزر میں محفوظ تمام ریکارڈز دستیاب ہیں۔ کلاؤڈ سنک روزانہ دوپہر 1:00 بجے خودکار بحال ہو جائے گا۔'
                : 'Firestore daily free quota reached for today — working from your saved browser cache. Cloud sync resets daily at 1:00 PM PKT.'
            );
          }
        } else if (quotaHit) {
          setLoginError(
            langRef.current === 'ur'
              ? 'آج کے لیے کلاؤڈ ڈیٹابیس کی مفت یومیہ حد (50,000 reads) پوری ہو چکی ہے، اس لیے نئے براؤزر میں سائن ان عارضی طور پر رکا ہوا ہے۔ یہ حد روزانہ پاکستانی وقت کے مطابق دوپہر 1:00 بجے خودکار ری سیٹ ہو جاتی ہے۔ اگر آپ پہلے Chrome میں سائن ان تھے تو وہاں محفوظ ریکارڈ دیکھا جا سکتا ہے۔'
              : 'Firestore daily free read limit (50,000 reads/day) is currently reached for today. Quota resets daily at 1:00 PM PKT (midnight US Pacific). Try again after reset, or open the browser where you previously signed in to view cached records.'
          );
          setUser(null);
        } else {
          setLoginError(err instanceof Error ? err.message : 'Profile load failed');
          setUser(null);
        }
      } finally {
        setAuthLoading(false);
      }
    });

    return () => unsub();
  }, [refreshQueueCount]);

  // Network listeners
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const isAuthorized = Boolean(
    user && user.isActive && (user.role === 'admin' || user.role === 'operator' || user.role === 'viewer')
  );
  const canEdit = Boolean(user && user.isActive && (user.role === 'admin' || user.role === 'operator'));

  const loadLocations = useCallback(
    async (billsSource: Bill[]) => {
      try {
        if (navigator.onLine && isAuthorized && user) {
          if (user.role === 'admin' || user.role === 'operator') {
            await seedDefaultLocationsIfEmpty(user.uid, true);
          }
          const res = await fetchLocationsFromCloud(billsSource);
          setLocations(res);
          await OfflineStore.setMeta('locations', res);
          const distKeys = Object.keys(res.districts);
          if (distKeys.length > 0) {
            setImpDistrict((prev) => {
              const nextDist = prev || distKeys[0];
              const ts = res.districts[nextDist] || [];
              setImpTehsil((prevT) => prevT || ts[0] || '');
              return nextDist;
            });
          }
          return;
        }
      } catch {
        // fallback to cache
      }
      const cached = await OfflineStore.getMeta<LocationsResponse>('locations');
      if (cached) setLocations(cached);
    },
    [isAuthorized, user]
  );

  const loadBills = useCallback(
    async (forceFull = false) => {
      if (!isAuthorized) return;
      setBillsLoading(true);
      try {
        const cached = await OfflineStore.getAllBills();
        if (cached.length > 0) {
          setAllBills(sortBillsList(cached));
        }

        if (!navigator.onLine) return;

        const lastSyncMs = await OfflineStore.getMeta<number>('lastBillsSyncMs');
        const wasPartial = Boolean(await OfflineStore.getMeta<boolean>('partialCacheMode'));
        setPartialCacheMode(wasPartial);

        if (!forceFull && cached.length > 0 && typeof lastSyncMs === 'number' && lastSyncMs > 0) {
          const [updated, count] = await Promise.all([
            fetchUpdatedBillsCloud(lastSyncMs),
            fetchCloudBillCount().catch(() => null),
          ]);
          if (count !== null) setCloudBillTotal(count);
          if (updated.length > 0) {
            const mergedMap = new Map<string, Bill>();
            for (const b of cached) mergedMap.set(b.id, b);
            for (const b of updated) mergedMap.set(b.id, b);
            const merged = sortBillsList(Array.from(mergedMap.values()));
            setAllBills(merged);
            await OfflineStore.putAllBills(merged);
            await loadLocations(merged);
          } else {
            await loadLocations(cached);
          }
          setCloudQuotaBanner('');
          await OfflineStore.setMeta('lastBillsSyncMs', Date.now());
          return;
        }

        if (!forceFull && cached.length === 0) {
          const count = await fetchCloudBillCount().catch(() => null);
          if (count !== null) setCloudBillTotal(count);
          if (count !== null && count > 8000) {
            const recent = await fetchRecentBillsCloud(1500);
            setAllBills(recent);
            setPartialCacheMode(true);
            await OfflineStore.putAllBills(recent);
            await OfflineStore.setMeta('partialCacheMode', true);
            await OfflineStore.setMeta('lastBillsSyncMs', Date.now());
            await loadLocations(recent);
            setCloudQuotaBanner('');
            return;
          }
        }

        const rows = await fetchAllBillsCloud();
        setAllBills(rows);
        setPartialCacheMode(false);
        setCloudBillTotal(rows.length);
        setCloudQuotaBanner('');
        await OfflineStore.putAllBills(rows);
        await OfflineStore.setMeta('partialCacheMode', false);
        await OfflineStore.setMeta('lastBillsSyncMs', Date.now());
        await loadLocations(rows);
      } catch (err) {
        if (err instanceof CloudQuotaError || isQuotaExceededError(err)) {
          const msg =
            langRef.current === 'ur'
              ? 'کلاؤڈ کی یومیہ ریڈ حد (50,000 reads/day) پوری ہو چکی ہے — فی الحال براؤزر میں محفوظ ریکارڈز دکھائے جا رہے ہیں۔'
              : 'Firestore daily read quota reached (50,000/day). Showing locally cached records until daily reset (1:00 PM PKT).';
          setCloudQuotaBanner(msg);
          pushToast('info', msg);
        } else {
          pushToast('error', err instanceof Error ? err.message : 'Failed to load bills');
        }
      } finally {
        setBillsLoading(false);
      }
    },
    [isAuthorized, loadLocations, pushToast]
  );

  const handleLoadVillageFromCloud = useCallback(
    async (villageName: string) => {
      const target = villageName.trim();
      if (!target) {
        pushToast('error', 'Select or enter a village name first.');
        return;
      }
      if (!navigator.onLine) {
        pushToast('error', 'Internet connection required to fetch from cloud.');
        return;
      }
      setLoadingVillage(true);
      try {
        const villageBills = await fetchVillageBillsCloud(target);
        const mergedMap = new Map<string, Bill>();
        for (const b of allBills) mergedMap.set(b.id, b);
        for (const b of villageBills) mergedMap.set(b.id, b);
        const merged = sortBillsList(Array.from(mergedMap.values()));
        setAllBills(merged);
        await OfflineStore.putAllBills(merged);
        setFVillages([target]);
        setRecordsDisplayLimit(250);
        pushToast('success', `Loaded ${villageBills.length} record(s) for ${target}.`);
      } catch (err) {
        if (err instanceof CloudQuotaError || isQuotaExceededError(err)) {
          pushToast('error', 'Firestore daily read quota reached. Try after 1:00 PM PKT.');
        } else {
          pushToast('error', err instanceof Error ? err.message : 'Could not load village');
        }
      } finally {
        setLoadingVillage(false);
      }
    },
    [allBills, pushToast]
  );

  const loadImportHistory = useCallback(async () => {
    if (!navigator.onLine || !isAuthorized) return;
    try {
      const items = await fetchImportsCloud();
      setImportHistory(items);
    } catch {
      // ignore
    }
  }, [isAuthorized]);

  const loadAdmin = useCallback(async () => {
    if (!navigator.onLine || user?.role !== 'admin') return;
    try {
      const [users, settings] = await Promise.all([
        fetchUsersAdminCloud(),
        fetchAppSettingsCloud(),
      ]);
      setUsersList(users);
      setCfgUrl(settings.eabiana_api_url);
      setCfgTimeout(settings.eabiana_api_timeout);
    } catch (err) {
      if (isQuotaExceededError(err)) {
        pushToast('info', 'Cloud daily quota reached — admin list unavailable until reset.');
      } else {
        pushToast('error', err instanceof Error ? err.message : 'Failed to load admin settings');
      }
    }
  }, [pushToast, user?.role]);

  const syncOfflineQueue = useCallback(async () => {
    if (!navigator.onLine || !user || !canEdit) return;
    const ops = await OfflineStore.getQueue();
    if (ops.length === 0) return;
    try {
      const res = await syncOfflineOpsCloud(user.uid, ops);
      await OfflineStore.clearQueue();
      await refreshQueueCount();
      await loadBills();
      pushToast('success', `Synced ${res.applied} offline change(s) to cloud.`);
    } catch (err) {
      pushToast('error', `Sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [canEdit, loadBills, pushToast, refreshQueueCount, user]);

  // Bootstrap workspace data once authenticated & approved
  useEffect(() => {
    if (!isAuthorized || !user) return;
    loadBills();
    if (user.role === 'admin') {
      loadAdmin();
    }
  }, [isAuthorized, user, loadBills, loadAdmin]);

  // Auto-sync when back online
  useEffect(() => {
    if (isOnline && canEdit && queueCount > 0) {
      syncOfflineQueue();
    }
  }, [isOnline, canEdit, queueCount, syncOfflineQueue]);

  // Derived filtered bills, facets & live reports
  const facets: BillsFacets = useMemo(() => computeFacets(allBills), [allBills]);

  const bills = useMemo(
    () =>
      filterBillsLocal(allBills, {
        districts: fDistricts,
        tehsils: fTehsils,
        villages: fVillages,
        years: fYears,
        seasons: fSeasons,
        statuses: fStatuses,
        khata: fKhata,
        owner: fOwner,
        father: fFather,
        psid: fPsid,
      }),
    [allBills, fDistricts, fTehsils, fVillages, fYears, fSeasons, fStatuses, fKhata, fOwner, fFather, fPsid]
  );

  const reports: ReportsData = useMemo(() => computeReportsFromBills(allBills), [allBills]);

  // Auth handlers
  const handleGoogleSignIn = async () => {
    setLoginError('');
    setLoginNotice('');
    setAuthSubmitting(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setLoginError(mapFirebaseAuthError(err));
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoginNotice('');
    const email = loginEmail.trim();
    if (!email || !loginPassword) {
      setLoginError('Email and password are required.');
      return;
    }
    setAuthSubmitting(true);
    try {
      await signInWithEmailAndPassword(auth, email, loginPassword);
      setLoginPassword('');
    } catch (err) {
      setLoginError(mapFirebaseAuthError(err));
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleForgotPassword = async () => {
    setLoginError('');
    setLoginNotice('');
    const email = loginEmail.trim();
    if (!email) {
      setLoginError('Enter your email address first to reset password.');
      return;
    }
    setAuthSubmitting(true);
    try {
      await sendPasswordResetEmail(auth, email);
      setLoginNotice(`Password reset link sent to ${email}.`);
    } catch (err) {
      setLoginError(mapFirebaseAuthError(err));
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleCheckEmailVerified = async () => {
    if (!auth.currentUser) return;
    setLoginError('');
    setLoginNotice('');
    setAuthSubmitting(true);
    try {
      await auth.currentUser.reload();
      if (!auth.currentUser.emailVerified) {
        setLoginError('Email is not verified yet. Please click the verification link in your inbox (check Spam folder too).');
        return;
      }
      await auth.currentUser.getIdToken(true);
      const profile = await ensureUserProfile(auth.currentUser);
      setUnverifiedEmail(null);
      setUser(profile);
      await OfflineStore.setMeta('user', profile);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Verification check failed');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    if (!auth.currentUser) return;
    setLoginError('');
    setLoginNotice('');
    setAuthSubmitting(true);
    try {
      await sendEmailVerification(auth.currentUser);
      setLoginNotice(`Verification email resent to ${auth.currentUser.email || unverifiedEmail}.`);
    } catch (err) {
      setLoginError(mapFirebaseAuthError(err));
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleRefreshApproval = async () => {
    if (!auth.currentUser) return;
    setAuthSubmitting(true);
    try {
      const profile = await ensureUserProfile(auth.currentUser);
      setUser(profile);
      await OfflineStore.setMeta('user', profile);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Could not refresh status');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    await OfflineStore.setMeta('user', null);
    setUser(null);
    setUnverifiedEmail(null);
    setAllBills([]);
    setActiveTab('dashboard');
  };

  // Switch tabs
  const switchTab = (tab: TabKey) => {
    setActiveTab(tab);
    setSidebarOpen(false);
    if (tab === 'import') loadImportHistory();
    if (tab === 'admin' && user?.role === 'admin') loadAdmin();
  };

  // Save or create bill
  const handleSaveBill = async (data: Partial<Bill>, id?: string) => {
    if (!user || !canEdit) return;
    if (navigator.onLine) {
      try {
        await createOrUpdateBillCloud(user.uid, data, id);
        setBillModalOpen(false);
        await loadBills();
        pushToast('success', id ? 'Record updated in cloud.' : 'Record added to cloud.');
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Save failed';
        pushToast('error', msg);
        return;
      }
    }
    await OfflineStore.enqueueOp({
      action: id ? 'update' : 'create',
      id: id ?? null,
      data,
    });
    await refreshQueueCount();
    setBillModalOpen(false);
    const cached = await OfflineStore.getAllBills();
    setAllBills(cached);
    pushToast('info', 'Saved to offline queue. Will sync when online.');
  };

  // Bulk delete
  const handleDeleteSelected = () => {
    if (selectedBillIds.length === 0) return;
    const deletable =
      user?.role === 'admin'
        ? selectedBillIds
        : selectedBillIds.filter((id) => {
            const b = allBills.find((x) => x.id === id);
            return b && b.payment_status !== 'Paid';
          });

    if (deletable.length === 0) {
      pushToast('error', 'Only an Admin can delete Paid records.');
      return;
    }

    setConfirmState({
      title: 'Delete Selected Records',
      message: `Are you sure you want to permanently delete ${deletable.length} selected bill record(s)?`,
      confirmLabel: 'Delete Records',
      danger: true,
      onConfirm: async () => {
        if (navigator.onLine) {
          await bulkDeleteBillsCloud(deletable);
          setSelectedBillIds([]);
          await loadBills();
          pushToast('success', 'Selected records deleted from cloud.');
          return;
        }
        for (const id of deletable) {
          await OfflineStore.enqueueOp({ action: 'delete', id });
        }
        setSelectedBillIds([]);
        await refreshQueueCount();
        const cached = await OfflineStore.getAllBills();
        setAllBills(cached);
        pushToast('info', 'Deletions queued for offline sync.');
      },
    });
  };

  const handleViewOriginalPdf = async (bill: Bill) => {
    if (!bill.source_pdf || !bill.source_page) {
      pushToast('error', 'Original PDF page reference is not available for this record.');
      return;
    }
    try {
      const raw = await OfflineStore.getPdfBlob(bill.source_pdf);
      if (!raw) {
        pushToast(
          'info',
          'Original PDF file is stored locally on the browser that imported it. Re-import the same PDF with "Retry failed pages" checked on this browser to view pages without duplicating PSIDs.'
        );
        return;
      }
      const bytes = await extractSinglePageFromBuffer(raw, bill.source_page);
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      const objUrl = URL.createObjectURL(blob);
      if (pdfModalUrl) URL.revokeObjectURL(pdfModalUrl);
      setPdfModalUrl(objUrl);
      setPdfModalPsid(bill.psid);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to extract PDF page');
    }
  };

  // Inspect Page 1 of selected PDF(s) to auto-fill District, Tehsil, and Village
  const handleSelectImportPdf = async (fileList: FileList | null) => {
    const files = Array.from(fileList || []);
    setImpFiles(files);
    setImpDetected(null);
    if (files.length === 0) return;

    const firstFile = files[0];
    setImpDetecting(true);
    try {
      const info = await inspectPdfMetadata(firstFile);
      setImpDetected(info);

      let resolvedDistrict = impDistrict;
      let resolvedTehsil = impTehsil;

      if (info.district) {
        const existingDistricts = Object.keys(locations.districts);
        const matchedDist = existingDistricts.find(
          (d) => d.toLowerCase() === info.district.toLowerCase()
        );
        resolvedDistrict = matchedDist || info.district;

        if (!matchedDist) {
          setLocations((prev) => ({
            ...prev,
            districts: {
              ...prev.districts,
              [resolvedDistrict]: info.tehsil ? [info.tehsil] : [],
            },
          }));
        }
        setImpDistrict(resolvedDistrict);
      }

      if (info.tehsil) {
        const existingTehsils = locations.districts[resolvedDistrict] || [];
        const matchedTehsil = existingTehsils.find(
          (th) => th.toLowerCase() === info.tehsil.toLowerCase()
        );
        resolvedTehsil = matchedTehsil || info.tehsil;

        if (!matchedTehsil) {
          setLocations((prev) => ({
            ...prev,
            districts: {
              ...prev.districts,
              [resolvedDistrict]: [
                ...(prev.districts[resolvedDistrict] || []),
                resolvedTehsil,
              ],
            },
          }));
        }
        setImpTehsil(resolvedTehsil);
      } else if (info.district) {
        const ts = locations.districts[resolvedDistrict] || [];
        if (ts.length > 0) setImpTehsil(ts[0]);
      }

      if (files.length === 1) {
        const fallbackVillage = firstFile.name.replace(/\.pdf$/i, '').trim();
        setImpVillage(info.village || fallbackVillage);
      } else {
        setImpVillage('');
      }
    } catch {
      if (files.length === 1) {
        const fallbackVillage = firstFile.name.replace(/\.pdf$/i, '').trim();
        if (fallbackVillage) setImpVillage((prev) => prev || fallbackVillage);
      }
    } finally {
      setImpDetecting(false);
    }
  };

  // Client-side single or multi-PDF batch import + upload to Firestore
  const handleImportPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !canEdit) return;
    if (impFiles.length === 0) {
      pushToast('error', 'Please select one or more PDF files.');
      return;
    }
    stopImportRef.current = false;
    setImporting(true);
    setImportQuotaNotice('');
    setImportProgress('Starting import...');
    setImportSummary(null);
    setImportLiveStats(
      impFiles.length > 1
        ? { done: 0, total: impFiles.length, added: 0, skipped: 0, errors: 0 }
        : null
    );

    try {
      const existingPsids = new Set(allBills.map((b) => b.psid));
      const knownLocationKeys = new Set(
        locations.locations.map(
          (l) => `${l.district.toLowerCase()}|${l.tehsil.toLowerCase()}|${l.village.toLowerCase()}`
        )
      );
      const isBatch = impFiles.length > 1;
      type PerFileResult = {
        filename: string;
        village: string;
        pages: number;
        added: number;
        duplicates: number;
        errors: number;
        status: 'ok' | 'skipped' | 'error';
        message?: string;
        failed_pages: (FailedPageInfo & { filename?: string; village?: string })[];
      };

      const orderedResults: (PerFileResult | undefined)[] = new Array(impFiles.length);
      const newlyAddedBills: Bill[] = [];
      let nextIdx = 0;
      let finishedCount = 0;
      let liveAdded = 0;
      let liveSkipped = 0;
      let liveErrors = 0;
      let hitQuota = false;
      const FILE_CONCURRENCY = isBatch ? 2 : 1;

      const worker = async () => {
        while (nextIdx < impFiles.length && !stopImportRef.current) {
          const idx = nextIdx++;
          const f = impFiles[idx];
          const prefix = isBatch
            ? `[${finishedCount + 1}/${impFiles.length}] ${f.name}: `
            : '';
          try {
            const res = await importPdfClientSide({
              uid: user.uid,
              userName: user.displayName,
              file: f,
              district: impDistrict,
              tehsil: impTehsil,
              village: isBatch ? '' : impVillage,
              preferPdfMetadata: isBatch,
              skipAlreadyImported: isBatch,
              knownLocationKeys,
              allowReimport: impReimport,
              existingPsids,
              onProgress: (msg) => setImportProgress(`${prefix}${msg}`),
            });

            if (res.addedBills.length > 0) {
              newlyAddedBills.push(...res.addedBills);
            }

            if (res.skippedFile) {
              liveSkipped++;
              orderedResults[idx] = {
                filename: res.filename,
                village: res.village,
                pages: 0,
                added: 0,
                duplicates: 0,
                errors: 0,
                status: 'skipped',
                message: 'Already imported (skipped)',
                failed_pages: [],
              };
            } else {
              liveAdded += res.added;
              liveErrors += res.errors;
              orderedResults[idx] = {
                filename: res.filename,
                village: res.village,
                pages: res.pages,
                added: res.added,
                duplicates: res.duplicates,
                errors: res.errors,
                status: 'ok',
                failed_pages: res.failed_pages.map((fp) => ({
                  ...fp,
                  filename: res.filename,
                  village: res.village,
                })),
              };
            }
          } catch (fileErr) {
            if (isQuotaExceededError(fileErr)) {
              hitQuota = true;
              stopImportRef.current = true;
            }
            if (!isBatch) {
              throw fileErr;
            }
            liveErrors++;
            const msg = fileErr instanceof Error ? fileErr.message : 'Import failed';
            orderedResults[idx] = {
              filename: f.name,
              village: f.name.replace(/\.pdf$/i, '').trim(),
              pages: 0,
              added: 0,
              duplicates: 0,
              errors: 1,
              status: 'error',
              message: msg,
              failed_pages: [],
            };
          } finally {
            finishedCount++;
            if (isBatch) {
              setImportLiveStats({
                done: finishedCount,
                total: impFiles.length,
                added: liveAdded,
                skipped: liveSkipped,
                errors: liveErrors,
              });
            }
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(FILE_CONCURRENCY, impFiles.length) }, () => worker())
      );

      let totalPages = 0;
      let totalAdded = 0;
      let totalDuplicates = 0;
      let totalErrors = 0;
      let totalSkippedFiles = 0;
      const allFailed: (FailedPageInfo & { filename?: string; village?: string })[] = [];
      const compactResults: {
        filename: string;
        village: string;
        pages: number;
        added: number;
        duplicates: number;
        errors: number;
        status: 'ok' | 'skipped' | 'error';
        message?: string;
      }[] = [];

      for (const r of orderedResults) {
        if (!r) continue;
        totalPages += r.pages;
        totalAdded += r.added;
        totalDuplicates += r.duplicates;
        totalErrors += r.errors;
        if (r.status === 'skipped') totalSkippedFiles++;
        allFailed.push(...r.failed_pages);
        const { failed_pages: _fp, ...rest } = r;
        compactResults.push(rest);
      }

      if (newlyAddedBills.length > 0) {
        const mergedMap = new Map<string, Bill>();
        for (const b of allBills) mergedMap.set(b.id, b);
        for (const b of newlyAddedBills) mergedMap.set(b.id, b);
        const nextAll = sortBillsList(Array.from(mergedMap.values()));
        setAllBills(nextAll);
        await OfflineStore.putAllBills(nextAll);
        await OfflineStore.setMeta('lastBillsSyncMs', Date.now());
      }

      const stoppedEarly = stopImportRef.current && compactResults.length < impFiles.length;
      if (hitQuota) {
        setImportQuotaNotice(
          'Firestore daily free-tier write quota (40,000 writes/day) has been reached. Records uploaded before this point are safely saved in the cloud. Wait until the daily reset (midnight Pacific / ~1:00 PM PKT) or upgrade your Firebase project to Blaze, then re-select the remaining files (keep "Retry failed pages" unchecked to auto-skip completed PDFs).'
        );
      }

      setImportSummary({
        filename: isBatch
          ? `${compactResults.length} / ${impFiles.length} PDF files`
          : compactResults[0]?.filename || impFiles[0].name,
        pages: totalPages,
        added: totalAdded,
        duplicates: totalDuplicates,
        errors: totalErrors,
        skippedFiles: totalSkippedFiles,
        stoppedEarly,
        failed_pages: allFailed,
        files: isBatch ? compactResults : undefined,
      });

      pushToast(
        hitQuota || totalErrors > 0 ? 'info' : 'success',
        `Imported ${totalAdded} bills (${totalSkippedFiles} PDFs already imported & skipped, ${totalErrors} errors).`
      );
      await loadImportHistory();
    } catch (err) {
      if (isQuotaExceededError(err)) {
        setImportQuotaNotice(
          'Firestore daily free-tier write quota (40,000 writes/day) has been reached. Wait for the daily reset (~1:00 PM PKT) or upgrade your Firebase project to Blaze.'
        );
      }
      pushToast('error', err instanceof Error ? err.message : 'Import failed');
    } finally {
      setImporting(false);
      setImportProgress('');
      setImportLiveStats(null);
      stopImportRef.current = false;
    }
  };

  // Payments check
  const handleCheckSelectedPsids = async () => {
    if (!navigator.onLine) {
      pushToast('error', 'Internet connection is required to check online PSID status.');
      return;
    }
    setCheckingPayments(true);
    try {
      const targetBills =
        selectedPayIds.length > 0
          ? bills.filter((b) => selectedPayIds.includes(b.id))
          : bills;
      const res = await checkPaymentsBatchCloud({
        selectedBills: targetBills,
        isAdmin: user?.role === 'admin',
      });
      setPayNotice(
        `${res.message} (Checked: ${res.checked}, Paid: ${res.paid}, Unpaid: ${res.unpaid}, Failed: ${res.failed})`
      );
      await loadBills();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Payment check failed');
    } finally {
      setCheckingPayments(false);
    }
  };

  const handleManualStatusUpdate = async (
    id: string,
    status: PaymentStatus,
    paymentDate = '',
    paymentMethod = ''
  ) => {
    if (!user) return;
    try {
      await updatePaymentManualCloud({
        id,
        payment_status: status,
        payment_date: paymentDate,
        payment_method: paymentMethod,
        operatorName: user.displayName,
      });
      setManualPayBill(null);
      await loadBills();
      pushToast('success', `Marked record as ${status}.`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleReconcileExcel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recFile) {
      pushToast('error', 'Please select a portal Excel/CSV file.');
      return;
    }
    setReconciling(true);
    try {
      const ab = await recFile.arrayBuffer();
      const table = await parsePortalTable(ab, recFile.name);
      const res = await reconcilePortalTableCloud({
        allBills,
        isAdmin: user?.role === 'admin',
        district: recDistrict,
        tehsil: recTehsil,
        village: recVillage,
        year: Number(recYear),
        season: recSeason,
        table,
      });
      const msg = `Portal Rows -> Paid: ${res.excel_paid}, Unpaid: ${res.excel_unpaid} | Local Matched -> Paid: ${res.matched_paid}, Unpaid: ${res.matched_unpaid}, Possible Paid: ${res.possible_paid}`;
      setRecResult(msg);
      pushToast('success', 'Portal reconciliation completed.');
      await loadBills();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reconciliation failed';
      setRecResult(msg);
      pushToast('error', msg);
    } finally {
      setReconciling(false);
    }
  };

  // Admin handlers
  const handleAddLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    try {
      await addLocationCloud(user.uid, locDistrict, locTehsil, locVillage);
      setLocDistrict('');
      setLocTehsil('');
      setLocVillage('');
      await loadLocations(allBills);
      pushToast('success', 'Location added.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to add location');
    }
  };

  const handleSaveApiSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    try {
      await saveAppSettingsCloud(user.uid, cfgUrl, cfgTimeout);
      pushToast('success', 'API settings saved.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to save API settings');
    }
  };

  const handleUpdateUserRoleOrStatus = async (
    targetUid: string,
    updates: { role?: UserRole; isActive?: boolean }
  ) => {
    try {
      await updateUserAdminCloud(targetUid, updates);
      await loadAdmin();
      pushToast('success', 'User permissions updated.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Could not update user');
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateUserNotice('');
    setCreatingUser(true);
    try {
      const res = await createUserAdminCloud({
        displayName: newUserName,
        email: newUserEmail,
        password: newUserPassword,
        role: newUserRole,
      });
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setNewUserRole('operator');
      await loadAdmin();
      const msg = res.verificationSent
        ? `User "${res.user.displayName}" (${res.user.role}) created. Verification link sent to ${res.user.email}.`
        : `User "${res.user.displayName}" (${res.user.role}) created.`;
      setCreateUserNotice(msg);
      pushToast('success', msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not create user';
      setCreateUserNotice(msg);
      pushToast('error', msg);
    } finally {
      setCreatingUser(false);
    }
  };

  const handleDeleteUser = (target: User) => {
    setConfirmState({
      title: 'Remove Team Member',
      message: `Revoke workspace access and remove "${target.displayName}" (${target.email || target.uid}) from the user directory?`,
      confirmLabel: 'Remove User',
      danger: true,
      onConfirm: async () => {
        try {
          await deleteUserAdminCloud(target.uid);
          await loadAdmin();
          pushToast('success', `Removed ${target.displayName} from workspace.`);
        } catch (err) {
          pushToast('error', err instanceof Error ? err.message : 'Could not remove user');
        }
      },
    });
  };

  const handleDownloadJsonBackup = async () => {
    try {
      const blob = await exportJsonBackupCloud();
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBlob(blob, `Village_Record_Backup_${stamp}.json`);
      pushToast('success', 'Cloud backup JSON downloaded.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Backup export failed');
    }
  };

  const handleDownloadLocalCacheBackup = () => {
    try {
      const blob = buildLocalJsonBackupBlob(allBills, locations.locations, importHistory);
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBlob(blob, `Village_Record_LocalCache_${stamp}.json`);
      pushToast('success', `Downloaded ${allBills.length.toLocaleString()} cached records (0 cloud reads).`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Local backup export failed');
    }
  };

  const handleRestoreBackup = () => {
    if (!user || !restoreFile) {
      pushToast('error', 'Choose a .json backup file first.');
      return;
    }
    setConfirmState({
      title: 'Restore Cloud Records from JSON',
      message:
        'Import missing PSID records from this backup file into Firestore? Existing PSIDs will be safely skipped without overwriting.',
      confirmLabel: 'Restore Records',
      danger: true,
      onConfirm: async () => {
        setRestoring(true);
        try {
          const existingPsids = new Set(allBills.map((b) => b.psid));
          const res = await restoreJsonBackupCloud(user.uid, restoreFile, existingPsids);
          setRestoreFile(null);
          await loadBills();
          pushToast(
            'success',
            `Restored ${res.restoredBills} records (${res.skippedDuplicates} existing PSIDs skipped).`
          );
        } finally {
          setRestoring(false);
        }
      },
    });
  };

  const handleExportExcel = async () => {
    try {
      const exportRows =
        selectedBillIds.length > 0
          ? bills.filter((b) => selectedBillIds.includes(b.id))
          : bills;
      const blob = await buildExcelBlob(exportRows);
      downloadBlob(blob, 'Abiana_Records.xlsx');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Excel export failed');
    }
  };

  const handleExportPdf = () => {
    try {
      const exportRows =
        selectedBillIds.length > 0
          ? bills.filter((b) => selectedBillIds.includes(b.id))
          : bills;
      const blob = buildPdfBlob(exportRows);
      downloadBlob(blob, 'Abiana_Records.pdf');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'PDF export failed');
    }
  };

  const villageSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const l of locations.locations) {
      if (l.village) set.add(l.village);
    }
    for (const b of locations.bill_villages) {
      if (b.village) set.add(b.village);
    }
    return Array.from(set).sort();
  }, [locations]);

  const clearFilters = () => {
    setFDistricts([]);
    setFTehsils([]);
    setFVillages([]);
    setFYears([]);
    setFSeasons([]);
    setFStatuses([]);
    setFKhata('');
    setFOwner('');
    setFFather('');
    setFPsid('');
  };

  const navItems: { key: TabKey; label: string; icon: React.ReactNode; adminOnly?: boolean }[] = [
    { key: 'dashboard', label: t.nav_dashboard, icon: <LayoutDashboard className="h-4 w-4 shrink-0" /> },
    { key: 'records', label: t.nav_records, icon: <Search className="h-4 w-4 shrink-0" /> },
    { key: 'import', label: t.nav_import, icon: <FileUp className="h-4 w-4 shrink-0" /> },
    { key: 'reports', label: t.nav_reports, icon: <BarChart3 className="h-4 w-4 shrink-0" /> },
    { key: 'payments', label: t.nav_payments, icon: <ShieldCheck className="h-4 w-4 shrink-0" /> },
    { key: 'admin', label: t.nav_admin, icon: <Database className="h-4 w-4 shrink-0" />, adminOnly: true },
  ];

  const kpiList = useMemo(() => {
    const o = reports.overall;
    return [
      { label: t.kpi_bills, value: o.total_bills.toLocaleString() },
      { label: t.kpi_khatas, value: o.total_khatas.toLocaleString() },
      { label: t.kpi_before, value: `Rs. ${Number(o.total_before || 0).toLocaleString()}` },
      {
        label: t.kpi_paid,
        value: `${o.paid_count} · Rs. ${Number(o.paid_amount || 0).toLocaleString()}`,
        tone: 'text-emerald-700',
      },
      {
        label: t.kpi_unpaid,
        value: `${o.unpaid_count} · Rs. ${Number(o.unpaid_amount || 0).toLocaleString()}`,
        tone: 'text-red-700',
      },
      {
        label: t.kpi_failed,
        value: o.failed_count.toLocaleString(),
        tone: 'text-amber-700',
      },
    ];
  }, [reports, t]);

  // ---------- Loading View ----------
  if (authLoading) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50 p-6">
        <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-8 text-center">
          <div className="mx-auto mb-4 h-10 w-10 animate-pulse rounded-lg bg-slate-200" />
          <div className="mx-auto h-4 w-48 rounded bg-slate-200" />
        </div>
      </div>
    );
  }

  // ---------- Email Verification Gate ----------
  if (!user && unverifiedEmail) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50 p-4">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 shadow-sm">
          <div className="mb-5 flex items-center justify-between border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              <BrandEmblem className="h-9 w-9 shrink-0" />
              <div>
                <h1 className="font-display text-base font-bold text-slate-900">{t.app_title}</h1>
                <p className="text-xs text-slate-500">{unverifiedEmail}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setLang(lang === 'ur' ? 'en' : 'ur')}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Globe className="h-3.5 w-3.5" />
              {lang === 'ur' ? 'English' : 'اردو'}
            </button>
          </div>

          <h2 className="font-display text-base font-semibold text-amber-800">
            {t.verify_email_title}
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">{t.verify_email_desc}</p>

          {loginError && (
            <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {loginError}
            </div>
          )}
          {loginNotice && (
            <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {loginNotice}
            </div>
          )}

          <div className="mt-5 flex flex-col gap-2.5">
            <button
              type="button"
              disabled={authSubmitting}
              onClick={handleCheckEmailVerified}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534] disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t.check_verify_btn}
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={authSubmitting}
                onClick={handleResendVerification}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Mail className="h-3.5 w-3.5" />
                {t.resend_verify_btn}
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                {t.logout}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ---------- Sign-In Gate (Email/Password + Google) ----------
  if (!user) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-900 p-4">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 shadow-2xl">
          <div className="mb-6 flex items-center justify-between border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              <BrandEmblem className="h-10 w-10 shrink-0" />
              <div>
                <h1 className="font-display text-lg font-bold text-slate-900">{t.app_title}</h1>
                <p className="text-xs text-slate-500">{t.app_sub}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setLang(lang === 'ur' ? 'en' : 'ur')}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Globe className="h-3.5 w-3.5" />
              {lang === 'ur' ? 'English' : 'اردو'}
            </button>
          </div>

          <div className="mb-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {t.login_title}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              {lang === 'ur'
                ? 'آپ کا تمام آبیانہ ریکارڈ محفوظ کلاؤڈ ڈیٹابیس میں محفوظ رہے گا۔ ای میل/پاس ورڈ یا Google اکاؤنٹ سے سائن ان کریں۔'
                : 'Sign in with your assigned email & password or your Google account to access Punjab e-Abiana billing & PSID records.'}
            </p>
          </div>

          {loginError && (
            <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {loginError}
            </div>
          )}
          {loginNotice && (
            <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {loginNotice}
            </div>
          )}

          <form onSubmit={handleEmailSignIn} className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {t.email_label}
              </label>
              <input
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-700">
                  {t.password_label}
                </label>
                <button
                  type="button"
                  disabled={authSubmitting}
                  onClick={handleForgotPassword}
                  className="text-[11px] font-medium text-[#14532D] hover:underline"
                >
                  {t.forgot_password}
                </button>
              </div>
              <div className="relative">
                <input
                  type={showLoginPassword ? 'text' : 'password'}
                  required
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="••••••"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 pe-9 text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPassword((v) => !v)}
                  className="absolute inset-y-0 end-0 flex items-center px-2.5 text-slate-400 hover:text-slate-600"
                  aria-label="Toggle password"
                >
                  {showLoginPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={authSubmitting}
              className="flex w-full items-center justify-center gap-2 rounded-md bg-[#14532D] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#166534] disabled:opacity-50"
            >
              <Mail className="h-4 w-4" />
              {authSubmitting ? '...' : t.email_signin_btn}
            </button>
          </form>

          <div className="my-4 flex items-center gap-3 text-xs text-slate-400">
            <div className="h-px flex-1 bg-slate-200" />
            <span>{lang === 'ur' ? 'یا' : 'OR'}</span>
            <div className="h-px flex-1 bg-slate-200" />
          </div>

          <button
            type="button"
            disabled={authSubmitting}
            onClick={handleGoogleSignIn}
            className="flex w-full items-center justify-center gap-2.5 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            <ShieldCheck className="h-4 w-4 text-[#14532D]" />
            {authSubmitting ? '...' : t.google_signin}
          </button>
        </div>
      </div>
    );
  }

  // ---------- Pending Approval Gate ----------
  if (!isAuthorized) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50 p-4">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 shadow-sm">
          <div className="mb-5 flex items-center justify-between border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              <BrandEmblem className="h-9 w-9 shrink-0" />
              <div>
                <h1 className="font-display text-base font-bold text-slate-900">{t.app_title}</h1>
                <p className="text-xs text-slate-500">{user.email || user.displayName}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setLang(lang === 'ur' ? 'en' : 'ur')}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Globe className="h-3.5 w-3.5" />
              {lang === 'ur' ? 'English' : 'اردو'}
            </button>
          </div>

          <h2 className="font-display text-base font-semibold text-amber-800">{t.pending_title}</h2>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">{t.pending_desc}</p>
          <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
            Status: <strong>{user.role}</strong> · Active: <strong>{user.isActive ? 'Yes' : 'No'}</strong>
          </div>

          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              disabled={authSubmitting}
              onClick={handleRefreshApproval}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534] disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {lang === 'ur' ? 'حیثیت چیک کریں' : 'Check Approval'}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              {t.logout}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---------- Main Authenticated Workspace ----------
  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`no-print fixed inset-y-0 start-0 z-40 flex w-64 flex-col bg-[#0F291E] text-emerald-50 transition-transform duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : lang === 'ur' ? 'translate-x-full' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-4">
          <BrandEmblem className="h-8 w-8 shrink-0" />
          <div className="min-w-0">
            <div className="font-display truncate text-sm font-semibold text-white">
              {t.app_title}
            </div>
            <div className="truncate text-xs text-emerald-200/80">
              {user.displayName} · {user.role}
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems
            .filter((item) => !item.adminOnly || user.role === 'admin')
            .map((item) => {
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => switchTab(item.key)}
                  className={`flex w-full items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2.5 text-start text-sm font-medium transition-colors ${
                    active
                      ? 'bg-[#166534] text-white'
                      : 'text-emerald-100/80 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
        </nav>

        <div className="border-t border-white/10 p-3">
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2.5 text-start text-sm font-medium text-emerald-100/80 transition-colors hover:bg-white/10 hover:text-white"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span>{t.logout}</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className="rounded-md border border-slate-200 p-2 text-slate-700 hover:bg-slate-50 lg:hidden"
              aria-label="Menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="font-display truncate text-sm font-semibold text-slate-900">
              {navItems.find((n) => n.key === activeTab)?.label}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-4 text-xs">
            <span
              className={`whitespace-nowrap font-medium ${
                isOnline ? 'text-emerald-700' : 'text-red-700'
              }`}
            >
              {isOnline ? t.online : t.offline}
            </span>
            {queueCount > 0 && (
              <button
                type="button"
                onClick={syncOfflineQueue}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t.sync_now} ({queueCount})
              </button>
            )}
          </div>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setLang(lang === 'ur' ? 'en' : 'ur')}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              <Globe className="h-3.5 w-3.5" />
              {lang === 'ur' ? 'English' : 'اردو'}
            </button>
          </div>
        </header>

        {/* Toast Stack */}
        {toasts.length > 0 && (
          <div className="no-print fixed bottom-4 end-4 z-50 flex max-w-sm flex-col gap-2">
            {toasts.map((toast) => (
              <div
                key={toast.id}
                className={`flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-xs font-medium shadow-lg ${
                  toast.kind === 'error'
                    ? 'border-red-200 bg-red-50 text-red-900'
                    : toast.kind === 'success'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-slate-200 bg-white text-slate-800'
                }`}
              >
                <span>{toast.text}</span>
                <button
                  type="button"
                  onClick={() =>
                    setToasts((prev) => prev.filter((item) => item.id !== toast.id))
                  }
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 lg:p-6">
          {cloudQuotaBanner && (
            <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <span>{cloudQuotaBanner}</span>
              <button
                type="button"
                onClick={() => setCloudQuotaBanner('')}
                className="font-medium underline"
              >
                Dismiss
              </button>
            </div>
          )}
          {partialCacheMode && cloudBillTotal !== null && allBills.length < cloudBillTotal && (
            <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-300 bg-white px-4 py-3 text-xs text-slate-700">
              <span>
                <strong className="text-slate-900">Quota-Safe Mode:</strong> Cloud holds{' '}
                <strong className="font-mono-num">{cloudBillTotal.toLocaleString()}</strong> bills;{' '}
                <strong className="font-mono-num">{allBills.length.toLocaleString()}</strong> are loaded in this browser to protect the 50,000/day free read limit. Load any village on demand in Records, or sync all when needed.
              </span>
              <button
                type="button"
                onClick={() => {
                  setConfirmState({
                    title: 'Sync All Cloud Records?',
                    message: `This will read all ${cloudBillTotal.toLocaleString()} bills from Firestore (which uses ${cloudBillTotal.toLocaleString()} of your 50,000 daily free reads). Continue?`,
                    confirmLabel: 'Sync All',
                    onConfirm: () => loadBills(true),
                  });
                }}
                className="whitespace-nowrap rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-100"
              >
                Sync All ({cloudBillTotal.toLocaleString()})
              </button>
            </div>
          )}
          {/* ---------------- DASHBOARD ---------------- */}
          {activeTab === 'dashboard' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                {kpiList.map((k) => (
                  <div
                    key={k.label}
                    className="rounded-lg border border-slate-200 bg-white p-4"
                  >
                    <div className="text-xs font-medium text-slate-500">{k.label}</div>
                    <div
                      className={`font-mono-num mt-1.5 text-lg font-semibold ${
                        k.tone || 'text-slate-900'
                      }`}
                    >
                      {k.value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    {t.village_summary}
                  </h2>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => switchTab('import')}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[#14532D] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#166534]"
                    >
                      <FileUp className="h-3.5 w-3.5" />
                      {t.go_to_import}
                    </button>
                  )}
                </div>

                {reports.by_village.length === 0 ? (
                  <div className="p-10 text-center">
                    <p className="text-sm font-medium text-slate-800">{t.empty_records_title}</p>
                    <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">
                      {t.empty_records_desc}
                    </p>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => switchTab('import')}
                        className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534]"
                      >
                        <FileUp className="h-3.5 w-3.5" />
                        {t.go_to_import}
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                          <th className="px-4 py-2.5 text-start font-semibold">District</th>
                          <th className="px-4 py-2.5 text-start font-semibold">Tehsil</th>
                          <th className="px-4 py-2.5 text-start font-semibold">Village</th>
                          <th className="px-4 py-2.5 text-end font-semibold">Bills</th>
                          <th className="px-4 py-2.5 text-end font-semibold">Khatas</th>
                          <th className="px-4 py-2.5 text-end font-semibold">Before Expiry</th>
                          <th className="px-4 py-2.5 text-end font-semibold">Paid</th>
                          <th className="px-4 py-2.5 text-end font-semibold">Unpaid</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {reports.by_village.map((v, i) => (
                          <tr key={`${v.district}-${v.village}-${i}`} className="hover:bg-slate-50">
                            <td className="px-4 py-2.5 whitespace-nowrap">{v.district}</td>
                            <td className="px-4 py-2.5 whitespace-nowrap">{v.tehsil}</td>
                            <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                              {v.village}
                            </td>
                            <td className="font-mono-num px-4 py-2.5 text-end">{v.bills}</td>
                            <td className="font-mono-num px-4 py-2.5 text-end">{v.khatas}</td>
                            <td className="font-mono-num px-4 py-2.5 text-end">
                              {Number(v.amount_before || 0).toLocaleString()}
                            </td>
                            <td className="font-mono-num px-4 py-2.5 text-end text-emerald-700">
                              {v.paid}
                            </td>
                            <td className="font-mono-num px-4 py-2.5 text-end text-red-700">
                              {v.unpaid}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ---------------- RECORDS & SEARCH ---------------- */}
          {activeTab === 'records' && (
            <div className="space-y-5">
              <div className="no-print rounded-lg border border-slate-200 bg-white p-5">
                <h2 className="font-display mb-4 text-sm font-semibold text-slate-900">
                  {t.search_filters}
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Districts (Multi)
                    </label>
                    <select
                      multiple
                      value={fDistricts}
                      onChange={(e) =>
                        setFDistricts(Array.from(e.target.selectedOptions, (o) => o.value))
                      }
                      className="h-24 w-full rounded-md border border-slate-300 bg-white p-1.5 text-xs"
                    >
                      {facets.districts.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Tehsils (Multi)
                    </label>
                    <select
                      multiple
                      value={fTehsils}
                      onChange={(e) =>
                        setFTehsils(Array.from(e.target.selectedOptions, (o) => o.value))
                      }
                      className="h-24 w-full rounded-md border border-slate-300 bg-white p-1.5 text-xs"
                    >
                      {facets.tehsils.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Villages (Multi)
                    </label>
                    <select
                      multiple
                      value={fVillages}
                      onChange={(e) =>
                        setFVillages(Array.from(e.target.selectedOptions, (o) => o.value))
                      }
                      className="h-24 w-full rounded-md border border-slate-300 bg-white p-1.5 text-xs"
                    >
                      {facets.villages.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Years (Multi)
                    </label>
                    <select
                      multiple
                      value={fYears}
                      onChange={(e) =>
                        setFYears(Array.from(e.target.selectedOptions, (o) => o.value))
                      }
                      className="h-24 w-full rounded-md border border-slate-300 bg-white p-1.5 text-xs"
                    >
                      {facets.years.map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Payment Status
                    </label>
                    <select
                      multiple
                      value={fStatuses}
                      onChange={(e) =>
                        setFStatuses(Array.from(e.target.selectedOptions, (o) => o.value))
                      }
                      className="h-24 w-full rounded-md border border-slate-300 bg-white p-1.5 text-xs"
                    >
                      <option value="Paid">Paid</option>
                      <option value="Unpaid">Unpaid</option>
                      <option value="Verification Failed">Verification Failed</option>
                      <option value="Possible Paid">Possible Paid</option>
                      <option value="Unverified">Unverified</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Season
                    </label>
                    <select
                      multiple
                      value={fSeasons}
                      onChange={(e) =>
                        setFSeasons(Array.from(e.target.selectedOptions, (o) => o.value))
                      }
                      className="h-16 w-full rounded-md border border-slate-300 bg-white p-1.5 text-xs"
                    >
                      <option value="Rabi">Rabi</option>
                      <option value="Kharif">Kharif</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Khata No
                    </label>
                    <input
                      value={fKhata}
                      onChange={(e) => setFKhata(e.target.value)}
                      className="font-mono-num w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Owner Name
                    </label>
                    <input
                      value={fOwner}
                      onChange={(e) => setFOwner(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Father Name
                    </label>
                    <input
                      value={fFather}
                      onChange={(e) => setFFather(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      PSID
                    </label>
                    <input
                      value={fPsid}
                      onChange={(e) => setFPsid(e.target.value)}
                      className="font-mono-num w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                  <button
                    type="button"
                    onClick={() => loadBills(false)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[#14532D] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#166534]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Sync Updates
                  </button>
                  <div className="flex items-center gap-1.5">
                    <input
                      list="village-datalist"
                      value={cloudVillagePick}
                      onChange={(e) => setCloudVillagePick(e.target.value)}
                      placeholder="Village from cloud..."
                      className="w-40 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      disabled={loadingVillage}
                      onClick={() => handleLoadVillageFromCloud(cloudVillagePick)}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Filter className="h-3.5 w-3.5" />
                      {loadingVillage ? 'Loading...' : 'Load Village'}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {t.clear_filters}
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setBillModalInitial(null);
                        setBillModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {t.add_record}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleExportExcel}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    {t.export_excel}
                  </button>
                  <button
                    type="button"
                    onClick={handleExportPdf}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    {t.export_pdf}
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    {t.print_view}
                  </button>
                  {canEdit && selectedBillIds.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-red-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-800"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t.delete_selected} ({selectedBillIds.length})
                    </button>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3 text-xs text-slate-600">
                  <span className="font-mono-num font-medium">
                    Showing {Math.min(recordsDisplayLimit, bills.length)} of {bills.length} matched ({allBills.length} cached
                    {cloudBillTotal !== null ? ` · ${cloudBillTotal.toLocaleString()} in cloud` : ''})
                  </span>
                </div>

                {billsLoading ? (
                  <div className="space-y-2 p-5">
                    {[1, 2, 3, 4].map((n) => (
                      <div key={n} className="h-9 animate-pulse rounded bg-slate-100" />
                    ))}
                  </div>
                ) : bills.length === 0 ? (
                  <div className="p-10 text-center">
                    <p className="text-sm font-medium text-slate-800">{t.empty_records_title}</p>
                    <p className="mt-1 text-xs text-slate-500">{t.empty_records_desc}</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                          <th className="no-print px-3 py-2.5 text-start">
                            <input
                              type="checkbox"
                              checked={
                                bills.length > 0 && selectedBillIds.length === bills.length
                              }
                              onChange={(e) =>
                                setSelectedBillIds(
                                  e.target.checked ? bills.map((b) => b.id) : []
                                )
                              }
                            />
                          </th>
                          <th className="px-3 py-2.5 text-start font-semibold">District</th>
                          <th className="px-3 py-2.5 text-start font-semibold">Tehsil</th>
                          <th className="px-3 py-2.5 text-start font-semibold">Village</th>
                          <th className="px-3 py-2.5 text-start font-semibold">Year</th>
                          <th className="px-3 py-2.5 text-start font-semibold">Season</th>
                          <th className="px-3 py-2.5 text-start font-semibold">Khata</th>
                          <th className="px-3 py-2.5 text-start font-semibold">Owner</th>
                          <th className="px-3 py-2.5 text-start font-semibold">Father</th>
                          <th className="px-3 py-2.5 text-start font-semibold">PSID</th>
                          <th className="px-3 py-2.5 text-end font-semibold">Before</th>
                          <th className="px-3 py-2.5 text-end font-semibold">After</th>
                          <th className="px-3 py-2.5 text-start font-semibold">Due Date</th>
                          <th className="px-3 py-2.5 text-start font-semibold">Status</th>
                          <th className="no-print px-3 py-2.5 text-start font-semibold">
                            Actions
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {bills.slice(0, recordsDisplayLimit).map((r) => {
                          const canModifyRow =
                            user.role === 'admin' ||
                            (user.role === 'operator' && r.payment_status !== 'Paid');
                          return (
                            <tr key={r.id} className="hover:bg-slate-50">
                              <td className="no-print px-3 py-2">
                                <input
                                  type="checkbox"
                                  checked={selectedBillIds.includes(r.id)}
                                  onChange={(e) =>
                                    setSelectedBillIds((prev) =>
                                      e.target.checked
                                        ? [...prev, r.id]
                                        : prev.filter((id) => id !== r.id)
                                    )
                                  }
                                />
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">{r.district}</td>
                              <td className="px-3 py-2 whitespace-nowrap">{r.tehsil}</td>
                              <td className="px-3 py-2 font-medium whitespace-nowrap">
                                {r.village}
                              </td>
                              <td className="font-mono-num px-3 py-2 whitespace-nowrap">
                                {r.year ?? ''}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">{r.season}</td>
                              <td className="font-mono-num px-3 py-2 whitespace-nowrap">
                                {r.khata}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">{r.owner}</td>
                              <td className="px-3 py-2 whitespace-nowrap">{r.father}</td>
                              <td className="font-mono-num px-3 py-2 whitespace-nowrap text-slate-800">
                                {r.psid}
                              </td>
                              <td className="font-mono-num px-3 py-2 text-end whitespace-nowrap">
                                {r.amount_before ?? ''}
                              </td>
                              <td className="font-mono-num px-3 py-2 text-end whitespace-nowrap">
                                {r.amount_after ?? ''}
                              </td>
                              <td className="font-mono-num px-3 py-2 whitespace-nowrap">
                                {r.due_date}
                              </td>
                              <td className="px-3 py-2">
                                <StatusCell status={r.payment_status} />
                              </td>
                              <td className="no-print px-3 py-2 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  {canModifyRow && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setBillModalInitial(r);
                                        setBillModalOpen(true);
                                      }}
                                      className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                    >
                                      Edit
                                    </button>
                                  )}
                                  {r.source_pdf && (
                                    <button
                                      type="button"
                                      onClick={() => handleViewOriginalPdf(r)}
                                      className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                    >
                                      Original PDF
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {bills.length > recordsDisplayLimit && (
                      <div className="flex items-center justify-center gap-3 border-t border-slate-200 px-4 py-3 text-xs">
                        <button
                          type="button"
                          onClick={() => setRecordsDisplayLimit((n) => n + 250)}
                          className="rounded-md border border-slate-300 bg-white px-4 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Show +250 More ({bills.length - recordsDisplayLimit} remaining)
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ---------------- PDF IMPORT ---------------- */}
          {activeTab === 'import' && (
            <div className="space-y-6">
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h2 className="font-display mb-4 text-sm font-semibold text-slate-900">
                  {t.import_pdf_heading}
                </h2>
                <form
                  onSubmit={handleImportPdf}
                  className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
                >
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      District
                    </label>
                    <select
                      required
                      value={impDistrict}
                      onChange={(e) => {
                        const nextD = e.target.value;
                        setImpDistrict(nextD);
                        const ts = locations.districts[nextD] || [];
                        setImpTehsil(ts[0] || '');
                      }}
                      className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      {Object.keys(locations.districts).map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Tehsil
                    </label>
                    <select
                      required
                      value={impTehsil}
                      onChange={(e) => setImpTehsil(e.target.value)}
                      className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      {(locations.districts[impDistrict] || []).map((th) => (
                        <option key={th} value={th}>
                          {th}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Village {impFiles.length > 1 ? '(Auto per PDF)' : '(e.g. 130/9L)'}
                    </label>
                    <input
                      required={impFiles.length <= 1}
                      disabled={impFiles.length > 1}
                      list="village-datalist"
                      value={impFiles.length > 1 ? '' : impVillage}
                      onChange={(e) => setImpVillage(e.target.value)}
                      placeholder={
                        impFiles.length > 1
                          ? `${impFiles.length} PDFs — auto-detected`
                          : '130/9L'
                      }
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      PDF File(s) — Single or Multiple
                    </label>
                    <input
                      ref={impFileInputRef}
                      required
                      multiple
                      type="file"
                      accept=".pdf"
                      onChange={(e) => handleSelectImportPdf(e.target.files)}
                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  {(impDetecting || impDetected || impFiles.length > 1) && (
                    <div className="text-xs text-slate-600 sm:col-span-2 lg:col-span-4">
                      {impDetecting ? (
                        <span>Reading Page 1 details from PDF...</span>
                      ) : impFiles.length > 1 ? (
                        <span>
                          <strong className="text-slate-900">
                            {impFiles.length} PDF files selected
                          </strong>{' '}
                          · District, Tehsil &amp; Village will be auto-detected from Page 1 of each PDF (with form/filename fallback).
                        </span>
                      ) : impDetected ? (
                        <span>
                          Auto-detected from PDF:{' '}
                          <strong className="text-slate-900">
                            {[impDetected.district, impDetected.tehsil, impDetected.village]
                              .filter(Boolean)
                              .join(' · ') || 'Filename fallback'}
                          </strong>
                          {impDetected.season && impDetected.year
                            ? ` · ${impDetected.season} ${impDetected.year}`
                            : ''}
                          {impDetected.pageCount ? ` · ${impDetected.pageCount} pages` : ''}
                        </span>
                      ) : null}
                    </div>
                  )}

                  <div className="flex items-center gap-2 sm:col-span-2">
                    <input
                      id="imp-reimport"
                      type="checkbox"
                      checked={impReimport}
                      onChange={(e) => setImpReimport(e.target.checked)}
                    />
                    <label htmlFor="imp-reimport" className="text-xs text-slate-700">
                      Retry failed pages on same PDF (skip duplicate PSIDs)
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 sm:col-span-2">
                    {importing && impFiles.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          stopImportRef.current = true;
                          setImportProgress('Stopping after current file(s)...');
                        }}
                        className="rounded-md border border-red-300 bg-white px-4 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
                      >
                        Stop Batch
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={importing || !canEdit}
                      className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-[#14532D] px-5 py-2 text-sm font-medium text-white hover:bg-[#166534] disabled:opacity-50"
                    >
                      <Upload className="h-4 w-4" />
                      {importing
                        ? importProgress || 'Parsing PDF pages...'
                        : impFiles.length > 1
                        ? `Import All ${impFiles.length} PDFs`
                        : t.import_btn}
                    </button>
                  </div>
                </form>

                {importLiveStats && (
                  <div className="mt-3 flex flex-wrap items-center gap-4 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-700">
                    <span className="font-mono-num font-semibold text-slate-900">
                      Files: {importLiveStats.done} / {importLiveStats.total}
                    </span>
                    <span className="font-mono-num text-emerald-700">
                      Added: {importLiveStats.added}
                    </span>
                    <span className="font-mono-num text-slate-600">
                      Already Imported (Skipped): {importLiveStats.skipped}
                    </span>
                    <span className="font-mono-num text-red-700">
                      Errors: {importLiveStats.errors}
                    </span>
                  </div>
                )}

                {importQuotaNotice && (
                  <div className="mt-4 rounded-md border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900">
                    <p className="font-semibold">Cloud Daily Write Limit Reached</p>
                    <p className="mt-1 leading-relaxed">{importQuotaNotice}</p>
                    <a
                      href={FIRESTORE_QUOTA_UPGRADE_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-block font-semibold underline"
                    >
                      Open Firebase Database Plan Settings
                    </a>
                  </div>
                )}

                {importSummary && (
                  <div className="mt-5 border-t border-slate-200 pt-4">
                    <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
                      <span className="font-semibold text-slate-900">
                        {importSummary.filename}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">Pages: {importSummary.pages}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num text-emerald-700">
                        Added: {importSummary.added}
                      </span>
                      {typeof importSummary.skippedFiles === 'number' &&
                        importSummary.skippedFiles > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-num text-slate-600">
                              Files Skipped: {importSummary.skippedFiles}
                            </span>
                          </>
                        )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">
                        Duplicates Skipped: {importSummary.duplicates}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num text-red-700">
                        Errors: {importSummary.errors}
                      </span>
                    </div>

                    {importSummary.files && importSummary.files.length > 1 && (
                      <div className="mt-4 max-h-96 overflow-auto rounded-md border border-slate-200">
                        <table className="w-full border-collapse text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                              <th className="px-3 py-2 text-start font-semibold">File</th>
                              <th className="px-3 py-2 text-start font-semibold">Village</th>
                              <th className="px-3 py-2 text-end font-semibold">Pages</th>
                              <th className="px-3 py-2 text-end font-semibold">Added</th>
                              <th className="px-3 py-2 text-end font-semibold">Duplicates</th>
                              <th className="px-3 py-2 text-end font-semibold">Errors</th>
                              <th className="px-3 py-2 text-start font-semibold">Result</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {importSummary.files.map((item, idx) => (
                              <tr key={`${item.filename}-${idx}`}>
                                <td className="px-3 py-2 font-medium whitespace-nowrap">
                                  {item.filename}
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap">{item.village}</td>
                                <td className="font-mono-num px-3 py-2 text-end">{item.pages}</td>
                                <td className="font-mono-num px-3 py-2 text-end text-emerald-700">
                                  {item.added}
                                </td>
                                <td className="font-mono-num px-3 py-2 text-end">
                                  {item.duplicates}
                                </td>
                                <td className="font-mono-num px-3 py-2 text-end text-red-700">
                                  {item.errors}
                                </td>
                                <td className="px-3 py-2 text-slate-600">
                                  {item.status === 'ok' ? (
                                    <span className="font-medium text-emerald-700">Completed</span>
                                  ) : item.status === 'skipped' ? (
                                    <span className="font-medium text-slate-500">
                                      Already Imported
                                    </span>
                                  ) : (
                                    <span className="text-red-700">{item.message || 'Failed'}</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {importSummary.failed_pages.length > 0 && (
                      <div className="mt-4 space-y-3">
                        <h3 className="text-xs font-semibold text-slate-900">
                          Failed Pages (Fix & Save Manually)
                        </h3>
                        {importSummary.failed_pages.map((fp, idx) => (
                          <div
                            key={`${fp.filename || 'pdf'}-${fp.page}-${idx}`}
                            className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs"
                          >
                            <div className="mb-1.5 flex items-center justify-between">
                              <span className="font-semibold text-red-700">
                                {fp.filename ? `${fp.filename} · ` : ''}Page {fp.page}: {fp.error}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setBillModalInitial({
                                    district: impDistrict,
                                    tehsil: impTehsil,
                                    village: fp.village || impVillage,
                                    season: 'Kharif',
                                    payment_status: 'Unverified',
                                    verification_note: `Fixed from PDF page ${fp.page}`,
                                  });
                                  setBillModalOpen(true);
                                }}
                                className="rounded bg-[#14532D] px-3 py-1 text-xs font-medium text-white hover:bg-[#166534]"
                              >
                                Fix & Add This Page
                              </button>
                            </div>
                            <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-600">
                              {fp.snippet}
                            </pre>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    {t.import_history}
                  </h3>
                </div>
                {importHistory.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">No imports yet</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                          <th className="px-4 py-2.5 text-start font-semibold">File</th>
                          <th className="px-4 py-2.5 text-start font-semibold">District</th>
                          <th className="px-4 py-2.5 text-start font-semibold">Tehsil</th>
                          <th className="px-4 py-2.5 text-start font-semibold">Village</th>
                          <th className="px-4 py-2.5 text-end font-semibold">Pages</th>
                          <th className="px-4 py-2.5 text-end font-semibold">Added</th>
                          <th className="px-4 py-2.5 text-end font-semibold">Duplicates</th>
                          <th className="px-4 py-2.5 text-end font-semibold">Errors</th>
                          <th className="px-4 py-2.5 text-start font-semibold">Date</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {importHistory.map((h) => (
                          <tr key={h.id} className="hover:bg-slate-50">
                            <td className="px-4 py-2 font-medium whitespace-nowrap">
                              {h.filename}
                            </td>
                            <td className="px-4 py-2 whitespace-nowrap">{h.district}</td>
                            <td className="px-4 py-2 whitespace-nowrap">{h.tehsil}</td>
                            <td className="px-4 py-2 whitespace-nowrap">{h.village}</td>
                            <td className="font-mono-num px-4 py-2 text-end">{h.pages}</td>
                            <td className="font-mono-num px-4 py-2 text-end text-emerald-700">
                              {h.added}
                            </td>
                            <td className="font-mono-num px-4 py-2 text-end">{h.duplicates}</td>
                            <td className="font-mono-num px-4 py-2 text-end text-red-700">
                              {h.errors}
                            </td>
                            <td className="font-mono-num px-4 py-2 whitespace-nowrap">
                              {h.imported_at}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ---------------- REPORTS ---------------- */}
          {activeTab === 'reports' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-semibold text-slate-900">
                  {t.reports_heading}
                </h2>
                <button
                  type="button"
                  onClick={() => loadBills(false)}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh Reports
                </button>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                {kpiList.map((k) => (
                  <div
                    key={k.label}
                    className="rounded-lg border border-slate-200 bg-white p-4"
                  >
                    <div className="text-xs font-medium text-slate-500">{k.label}</div>
                    <div
                      className={`font-mono-num mt-1.5 text-lg font-semibold ${
                        k.tone || 'text-slate-900'
                      }`}
                    >
                      {k.value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3 text-sm font-semibold text-slate-900">
                  Season & Year Wise Summary
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="px-4 py-2.5 text-start font-semibold">Year</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Season</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Bills</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Khatas</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Amount</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Paid</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Unpaid</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reports.by_season.map((s, idx) => (
                        <tr key={`${s.year}-${s.season}-${idx}`} className="hover:bg-slate-50">
                          <td className="font-mono-num px-4 py-2">{s.year ?? ''}</td>
                          <td className="px-4 py-2">{s.season}</td>
                          <td className="font-mono-num px-4 py-2 text-end">{s.bills}</td>
                          <td className="font-mono-num px-4 py-2 text-end">{s.khatas}</td>
                          <td className="font-mono-num px-4 py-2 text-end">
                            {Number(s.amount_before || 0).toLocaleString()}
                          </td>
                          <td className="font-mono-num px-4 py-2 text-end text-emerald-700">
                            {s.paid}
                          </td>
                          <td className="font-mono-num px-4 py-2 text-end text-red-700">
                            {s.unpaid}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3 text-sm font-semibold text-slate-900">
                  District / Tehsil Wise Summary
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="px-4 py-2.5 text-start font-semibold">District</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Tehsil</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Bills</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Khatas</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reports.by_district_tehsil.map((d, idx) => (
                        <tr key={`${d.district}-${d.tehsil}-${idx}`} className="hover:bg-slate-50">
                          <td className="px-4 py-2">{d.district}</td>
                          <td className="px-4 py-2">{d.tehsil}</td>
                          <td className="font-mono-num px-4 py-2 text-end">{d.bills}</td>
                          <td className="font-mono-num px-4 py-2 text-end">{d.khatas}</td>
                          <td className="font-mono-num px-4 py-2 text-end">
                            {Number(d.amount_before || 0).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3 text-sm font-semibold text-slate-900">
                  Khata Wise Summary (Top 500)
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="px-4 py-2.5 text-start font-semibold">Village</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Khata</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Owners</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Bills</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Amount</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Paid</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Unpaid</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reports.by_khata.map((k, idx) => (
                        <tr key={`${k.village}-${k.khata}-${idx}`} className="hover:bg-slate-50">
                          <td className="px-4 py-2">{k.village}</td>
                          <td className="font-mono-num px-4 py-2">{k.khata}</td>
                          <td className="px-4 py-2">{k.owners}</td>
                          <td className="font-mono-num px-4 py-2 text-end">{k.bills}</td>
                          <td className="font-mono-num px-4 py-2 text-end">
                            {Number(k.amount_before || 0).toLocaleString()}
                          </td>
                          <td className="font-mono-num px-4 py-2 text-end text-emerald-700">
                            {k.paid}
                          </td>
                          <td className="font-mono-num px-4 py-2 text-end text-red-700">
                            {k.unpaid}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ---------------- PSID VERIFICATION & RECONCILIATION ---------------- */}
          {activeTab === 'payments' && (
            <div className="space-y-6">
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h2 className="font-display mb-2 text-sm font-semibold text-slate-900">
                  {t.payments_heading}
                </h2>
                <p className="mb-4 text-xs leading-relaxed text-slate-600">
                  Check Payment Status queries your authorized verification API if configured in Admin. When no public API is configured, unverified rows are marked as Verification Failed so no false Paid status is shown—you can verify directly on e-Abiana Portal or upload a FORM-2 Excel/CSV export below.
                </p>

                <div className="mb-4 flex flex-wrap items-center gap-2">
                  {canEdit && (
                    <button
                      type="button"
                      disabled={checkingPayments}
                      onClick={handleCheckSelectedPsids}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534] disabled:opacity-50"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      {checkingPayments ? 'Checking...' : t.check_psid_btn}
                    </button>
                  )}
                  <a
                    href="https://eabiana-irrigation.punjab.gov.pk/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {t.open_portal}
                  </a>
                  <button
                    type="button"
                    onClick={() => loadBills(false)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Refresh
                  </button>
                </div>

                {payNotice && (
                  <div className="mb-4 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700">
                    {payNotice}
                  </div>
                )}

                <div className="overflow-x-auto rounded-md border border-slate-200">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="px-3 py-2.5 text-start">
                          <input
                            type="checkbox"
                            checked={
                              bills.length > 0 && selectedPayIds.length === bills.length
                            }
                            onChange={(e) =>
                              setSelectedPayIds(
                                e.target.checked ? bills.map((b) => b.id) : []
                              )
                            }
                          />
                        </th>
                        <th className="px-3 py-2.5 text-start font-semibold">Village</th>
                        <th className="px-3 py-2.5 text-start font-semibold">Year / Season</th>
                        <th className="px-3 py-2.5 text-start font-semibold">Khata</th>
                        <th className="px-3 py-2.5 text-start font-semibold">Owner</th>
                        <th className="px-3 py-2.5 text-start font-semibold">PSID</th>
                        <th className="px-3 py-2.5 text-end font-semibold">Amount</th>
                        <th className="px-3 py-2.5 text-start font-semibold">Status</th>
                        <th className="px-3 py-2.5 text-start font-semibold">Note / Paid Info</th>
                        <th className="px-3 py-2.5 text-start font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {bills.slice(0, payDisplayLimit).map((r) => {
                        const canModifyRow =
                          user.role === 'admin' ||
                          (user.role === 'operator' && r.payment_status !== 'Paid');
                        return (
                          <tr key={r.id} className="hover:bg-slate-50">
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                checked={selectedPayIds.includes(r.id)}
                                onChange={(e) =>
                                  setSelectedPayIds((prev) =>
                                    e.target.checked
                                      ? [...prev, r.id]
                                      : prev.filter((id) => id !== r.id)
                                  )
                                }
                              />
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.village}</td>
                            <td className="font-mono-num px-3 py-2 whitespace-nowrap">
                              {r.year ?? ''} {r.season}
                            </td>
                            <td className="font-mono-num px-3 py-2 whitespace-nowrap">{r.khata}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.owner}</td>
                            <td className="font-mono-num px-3 py-2 whitespace-nowrap">{r.psid}</td>
                            <td className="font-mono-num px-3 py-2 text-end whitespace-nowrap">
                              {r.amount_before ?? ''}
                            </td>
                            <td className="px-3 py-2">
                              <StatusCell status={r.payment_status} />
                            </td>
                            <td className="max-w-xs truncate px-3 py-2 text-slate-600">
                              {[r.payment_date, r.payment_method, r.verification_note]
                                .filter(Boolean)
                                .join(' · ')}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard.writeText(r.psid);
                                    setPayNotice(`PSID copied: ${r.psid}`);
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  <Copy className="h-3 w-3" />
                                  Copy
                                </button>
                                {canModifyRow && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => setManualPayBill(r)}
                                      className="rounded bg-[#14532D] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#166534]"
                                    >
                                      Paid
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleManualStatusUpdate(r.id, 'Unpaid')}
                                      className="rounded bg-red-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-800"
                                    >
                                      Unpaid
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {bills.length > payDisplayLimit && (
                    <div className="flex items-center justify-center border-t border-slate-200 px-4 py-3 text-xs">
                      <button
                        type="button"
                        onClick={() => setPayDisplayLimit((n) => n + 250)}
                        className="rounded-md border border-slate-300 bg-white px-4 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Show +250 More ({bills.length - payDisplayLimit} remaining)
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h3 className="font-display mb-4 text-sm font-semibold text-slate-900">
                  {t.reconcile_heading}
                </h3>
                <form
                  onSubmit={handleReconcileExcel}
                  className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
                >
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      District
                    </label>
                    <input
                      required
                      value={recDistrict}
                      onChange={(e) => setRecDistrict(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Tehsil
                    </label>
                    <input
                      required
                      value={recTehsil}
                      onChange={(e) => setRecTehsil(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Village
                    </label>
                    <input
                      required
                      list="village-datalist"
                      value={recVillage}
                      onChange={(e) => setRecVillage(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Year
                    </label>
                    <input
                      required
                      type="number"
                      value={recYear}
                      onChange={(e) => setRecYear(e.target.value)}
                      className="font-mono-num w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Season
                    </label>
                    <select
                      value={recSeason}
                      onChange={(e) => setRecSeason(e.target.value)}
                      className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="Kharif">Kharif</option>
                      <option value="Rabi">Rabi</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Portal Export File (.xlsx / .xls / .csv)
                    </label>
                    <input
                      required
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      onChange={(e) => setRecFile(e.target.files?.[0] || null)}
                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2 lg:col-span-3">
                    <button
                      type="submit"
                      disabled={reconciling || !canEdit}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534] disabled:opacity-50"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5" />
                      {reconciling ? 'Comparing...' : 'Compare Portal Excel'}
                    </button>
                  </div>
                </form>
                {recResult && (
                  <p className="mt-3 text-xs font-medium text-slate-700">{recResult}</p>
                )}
              </div>
            </div>
          )}

          {/* ---------------- ADMIN & BACKUP ---------------- */}
          {activeTab === 'admin' && user.role === 'admin' && (
            <div className="space-y-6">
              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h2 className="font-display mb-4 text-sm font-semibold text-slate-900">
                  {t.admin_locations}
                </h2>
                <form
                  onSubmit={handleAddLocation}
                  className="grid grid-cols-1 gap-4 sm:grid-cols-4"
                >
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      District
                    </label>
                    <input
                      required
                      value={locDistrict}
                      onChange={(e) => setLocDistrict(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Tehsil
                    </label>
                    <input
                      required
                      value={locTehsil}
                      onChange={(e) => setLocTehsil(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Village (optional)
                    </label>
                    <input
                      value={locVillage}
                      onChange={(e) => setLocVillage(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="flex items-end">
                    <button
                      type="submit"
                      className="w-full whitespace-nowrap rounded-md bg-[#14532D] px-4 py-2 text-sm font-medium text-white hover:bg-[#166534]"
                    >
                      Add Location
                    </button>
                  </div>
                </form>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h2 className="font-display mb-4 text-sm font-semibold text-slate-900">
                  {t.admin_api}
                </h2>
                <form
                  onSubmit={handleSaveApiSettings}
                  className="grid grid-cols-1 gap-4 sm:grid-cols-3"
                >
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Authorized API Endpoint URL
                    </label>
                    <input
                      value={cfgUrl}
                      onChange={(e) => setCfgUrl(e.target.value)}
                      placeholder="https://..."
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Timeout (sec)
                    </label>
                    <input
                      value={cfgTimeout}
                      onChange={(e) => setCfgTimeout(e.target.value)}
                      className="font-mono-num w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="flex items-end">
                    <button
                      type="submit"
                      className="w-full whitespace-nowrap rounded-md bg-[#14532D] px-4 py-2 text-sm font-medium text-white hover:bg-[#166534]"
                    >
                      Save API Settings
                    </button>
                  </div>
                </form>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-slate-900">
                      {t.admin_users}
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Create staff accounts directly with Email &amp; Password, or approve team members who sign in with Google.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={loadAdmin}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Refresh
                  </button>
                </div>

                {/* Create New User Form */}
                <form
                  onSubmit={handleCreateUser}
                  className="mb-5 rounded-md border border-slate-200 bg-slate-50 p-4"
                >
                  <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-slate-900">
                    <UserPlus className="h-4 w-4 text-[#14532D]" />
                    <span>{t.create_user_title}</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Full Name
                      </label>
                      <input
                        required
                        value={newUserName}
                        onChange={(e) => setNewUserName(e.target.value)}
                        placeholder="e.g. Muhammad Ali"
                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Email
                      </label>
                      <input
                        required
                        type="email"
                        value={newUserEmail}
                        onChange={(e) => setNewUserEmail(e.target.value)}
                        placeholder="staff@example.com"
                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Password (min 6)
                      </label>
                      <div className="relative">
                        <input
                          required
                          minLength={6}
                          type={showNewUserPassword ? 'text' : 'password'}
                          value={newUserPassword}
                          onChange={(e) => setNewUserPassword(e.target.value)}
                          placeholder="••••••"
                          className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 pe-9 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewUserPassword((v) => !v)}
                          className="absolute inset-y-0 end-0 flex items-center px-2.5 text-slate-400 hover:text-slate-600"
                          aria-label="Toggle password"
                        >
                          {showNewUserPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Role
                      </label>
                      <select
                        value={newUserRole}
                        onChange={(e) =>
                          setNewUserRole(e.target.value as Exclude<UserRole, 'pending'>)
                        }
                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                      >
                        <option value="viewer">Viewer (Read Only)</option>
                        <option value="operator">Operator (Import &amp; Edit)</option>
                        <option value="admin">Admin (Full Access)</option>
                      </select>
                    </div>
                    <div className="flex items-end">
                      <button
                        type="submit"
                        disabled={creatingUser}
                        className="inline-flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-[#14532D] px-4 py-2 text-sm font-medium text-white hover:bg-[#166534] disabled:opacity-50"
                      >
                        <UserPlus className="h-4 w-4" />
                        {creatingUser ? 'Creating...' : t.create_user_btn}
                      </button>
                    </div>
                  </div>
                  {createUserNotice && (
                    <p className="mt-3 text-xs font-medium text-slate-700">{createUserNotice}</p>
                  )}
                </form>

                <div className="overflow-x-auto rounded-md border border-slate-200">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="px-4 py-2.5 text-start font-semibold">Name</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Email</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Role</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Active</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {usersList.map((u) => {
                        const isSelf = u.uid === user.uid;
                        return (
                          <tr key={u.uid} className="hover:bg-slate-50">
                            <td className="px-4 py-2 font-medium">{u.displayName}</td>
                            <td className="px-4 py-2 text-slate-600">{u.email || '—'}</td>
                            <td className="px-4 py-2">
                              <select
                                disabled={isSelf}
                                value={u.role}
                                onChange={(e) =>
                                  handleUpdateUserRoleOrStatus(u.uid, {
                                    role: e.target.value as UserRole,
                                    isActive: e.target.value !== 'pending',
                                  })
                                }
                                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs disabled:opacity-60"
                              >
                                <option value="pending">Pending</option>
                                <option value="viewer">Viewer</option>
                                <option value="operator">Operator</option>
                                <option value="admin">Admin</option>
                              </select>
                            </td>
                            <td className="px-4 py-2">{u.isActive ? 'Yes' : 'No'}</td>
                            <td className="px-4 py-2">
                              {!isSelf && (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleUpdateUserRoleOrStatus(u.uid, {
                                        isActive: !u.isActive,
                                      })
                                    }
                                    className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    {u.isActive ? 'Disable' : 'Enable'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteUser(u)}
                                    className="rounded border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                                  >
                                    Remove
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h2 className="font-display mb-4 text-sm font-semibold text-slate-900">
                  {t.admin_backups}
                </h2>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleDownloadLocalCacheBackup}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download Local Cache JSON (0 Cloud Reads)
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJsonBackup}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download Full Cloud JSON
                  </button>
                  <input
                    type="file"
                    accept=".json"
                    onChange={(e) => setRestoreFile(e.target.files?.[0] || null)}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={restoring}
                    onClick={handleRestoreBackup}
                    className="whitespace-nowrap rounded-md bg-amber-600 px-4 py-2 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    {restoring ? 'Restoring...' : 'Restore From .json File'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Shared Village Autocomplete Datalist */}
      <datalist id="village-datalist">
        {villageSuggestions.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>

      {/* Modals */}
      <BillModal
        open={billModalOpen}
        initial={billModalInitial}
        saveLabel={t.save}
        cancelLabel={t.cancel}
        onClose={() => setBillModalOpen(false)}
        onSave={handleSaveBill}
      />

      <OriginalPdfModal
        open={Boolean(pdfModalUrl)}
        pdfUrl={pdfModalUrl}
        psid={pdfModalPsid}
        onClose={() => {
          if (pdfModalUrl) URL.revokeObjectURL(pdfModalUrl);
          setPdfModalUrl(null);
          setPdfModalPsid('');
        }}
      />

      <ManualPaymentModal
        open={Boolean(manualPayBill)}
        bill={manualPayBill}
        onClose={() => setManualPayBill(null)}
        onConfirmPaid={(id, pDate, pMethod) =>
          handleManualStatusUpdate(id, 'Paid', pDate, pMethod)
        }
      />

      {confirmState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-xl">
            <h3 className="font-display text-base font-semibold text-slate-900">
              {confirmState.title}
            </h3>
            <p className="mt-2 text-sm text-slate-600">{confirmState.message}</p>
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmState(null)}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={async () => {
                  const fn = confirmState.onConfirm;
                  setConfirmState(null);
                  await fn();
                }}
                className={`rounded-md px-4 py-2 text-xs font-medium text-white ${
                  confirmState.danger
                    ? 'bg-red-700 hover:bg-red-800'
                    : 'bg-[#14532D] hover:bg-[#166534]'
                }`}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
