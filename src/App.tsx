import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  FileUp,
  Filter,
  Globe,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { I18N, type LangCode } from './lib/i18n';
import { OfflineStore } from './lib/offline';
import { inspectPdfMetadata, type PdfInspectResult } from './lib/pdfInspect';
import type {
  BackupFileItem,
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
    <svg
      viewBox="0 0 128 128"
      className={className}
      aria-hidden="true"
    >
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

export default function App() {
  const [lang, setLang] = useState<LangCode>(() => {
    const saved = localStorage.getItem('vrm_lang');
    return saved === 'en' ? 'en' : 'ur';
  });
  const t = I18N[lang];

  // Auth & token held strictly in memory
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);

  // Login / setup form state
  const [loginUsername, setLoginUsername] = useState('admin');
  const [loginFullName, setLoginFullName] = useState('System Administrator');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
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

  const pushToast = useCallback(
    (kind: ToastMessage['kind'], text: string) => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 5000);
    },
    []
  );

  // Core data state
  const [locations, setLocations] = useState<LocationsResponse>({
    districts: {},
    locations: [],
    bill_villages: [],
  });
  const [bills, setBills] = useState<Bill[]>([]);
  const [billsTotal, setBillsTotal] = useState(0);
  const [billsLoading, setBillsLoading] = useState(false);
  const [facets, setFacets] = useState<BillsFacets>({
    districts: [],
    tehsils: [],
    villages: [],
    years: [],
    seasons: [],
  });
  const [reports, setReports] = useState<ReportsData | null>(null);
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
  const [selectedBillIds, setSelectedBillIds] = useState<number[]>([]);

  // Modals
  const [billModalOpen, setBillModalOpen] = useState(false);
  const [billModalInitial, setBillModalInitial] = useState<Partial<Bill> | null>(null);
  const [pdfModalUrl, setPdfModalUrl] = useState<string | null>(null);
  const [pdfModalPsid, setPdfModalPsid] = useState('');
  const [manualPayBill, setManualPayBill] = useState<Bill | null>(null);

  // PDF Import state
  const [impDistrict, setImpDistrict] = useState('');
  const [impTehsil, setImpTehsil] = useState('');
  const [impVillage, setImpVillage] = useState('');
  const [impReimport, setImpReimport] = useState(false);
  const [impFile, setImpFile] = useState<File | null>(null);
  const [impDetecting, setImpDetecting] = useState(false);
  const [impDetected, setImpDetected] = useState<PdfInspectResult | null>(null);
  const [importing, setImporting] = useState(false);
  const [importSummary, setImportSummary] = useState<{
    filename: string;
    pages: number;
    added: number;
    duplicates: number;
    errors: number;
    failed_pages: FailedPageInfo[];
  } | null>(null);
  const impFileInputRef = useRef<HTMLInputElement | null>(null);

  // Payments tab state
  const [selectedPayIds, setSelectedPayIds] = useState<number[]>([]);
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
  const [cfgKey, setCfgKey] = useState('');
  const [cfgKeySet, setCfgKeySet] = useState(false);
  const [cfgTimeout, setCfgTimeout] = useState('12');
  const [usersList, setUsersList] = useState<User[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newFullName, setNewFullName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('operator');
  const [backups, setBackups] = useState<BackupFileItem[]>([]);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);

  // Sync language direction
  useEffect(() => {
    document.body.dir = lang === 'ur' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
    localStorage.setItem('vrm_lang', lang);
  }, [lang]);

  // Authenticated fetch helper
  const apiFetch = useCallback(
    async <T,>(url: string, opts: RequestInit = {}): Promise<T> => {
      const headers = new Headers(opts.headers || {});
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`);
      }
      const res = await fetch(url, { ...opts, headers });
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('application/json') ? await res.json() : await res.text();
      if (!res.ok) {
        const msg =
          typeof data === 'object' && data && 'detail' in data
            ? String((data as { detail: string }).detail)
            : `Error ${res.status}`;
        throw new Error(msg);
      }
      return data as T;
    },
    [authToken]
  );

  const refreshQueueCount = useCallback(async () => {
    const q = await OfflineStore.getQueue();
    setQueueCount(q.length);
  }, []);

  // Check initial auth status
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const status = await fetch('/api/auth/status').then((r) => r.json());
        if (active) setNeedsSetup(Boolean(status?.needsSetup));
      } catch {
        if (!navigator.onLine) {
          const cachedUser = await OfflineStore.getMeta<User>('user');
          if (active && cachedUser) setUser(cachedUser);
        }
      } finally {
        if (active) setAuthLoading(false);
      }
    })();
    refreshQueueCount();
    return () => {
      active = false;
    };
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

  const loadLocations = useCallback(async () => {
    try {
      const res = await apiFetch<LocationsResponse>('/api/locations');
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
    } catch {
      const cached = await OfflineStore.getMeta<LocationsResponse>('locations');
      if (cached) setLocations(cached);
    }
  }, [apiFetch]);

  const buildFilterQs = useCallback(
    (extra: Record<string, string> = {}) => {
      const p = new URLSearchParams();
      const map: Record<string, string> = {
        districts: fDistricts.join(','),
        tehsils: fTehsils.join(','),
        villages: fVillages.join(','),
        years: fYears.join(','),
        seasons: fSeasons.join(','),
        statuses: fStatuses.join(','),
        khata: fKhata.trim(),
        owner: fOwner.trim(),
        father: fFather.trim(),
        psid: fPsid.trim(),
        ...extra,
      };
      for (const [k, v] of Object.entries(map)) {
        if (v) p.set(k, v);
      }
      return p.toString();
    },
    [fDistricts, fTehsils, fVillages, fYears, fSeasons, fStatuses, fKhata, fOwner, fFather, fPsid]
  );

  const loadBills = useCallback(
    async (overrideEmpty = false) => {
      setBillsLoading(true);
      try {
        const qs = overrideEmpty ? 'limit=2000' : buildFilterQs({ limit: '2000' });
        if (navigator.onLine && authToken) {
          const res = await apiFetch<{
            items: Bill[];
            total: number;
            facets: BillsFacets;
          }>(`/api/bills?${qs}`);
          setBills(res.items);
          setBillsTotal(res.total);
          setFacets(res.facets);
          if (qs === 'limit=2000') {
            await OfflineStore.putAllBills(res.items);
          }
          return;
        }
        const all = await OfflineStore.getAllBills();
        const filtered = all.filter((b) => {
          if (fDistricts.length && !fDistricts.includes(b.district)) return false;
          if (fTehsils.length && !fTehsils.includes(b.tehsil)) return false;
          if (fVillages.length && !fVillages.includes(b.village)) return false;
          if (fYears.length && !fYears.includes(String(b.year))) return false;
          if (fSeasons.length && !fSeasons.includes(b.season)) return false;
          if (fStatuses.length && !fStatuses.includes(b.payment_status)) return false;
          if (fKhata && !b.khata.toLowerCase().includes(fKhata.toLowerCase())) return false;
          if (fOwner && !b.owner.toLowerCase().includes(fOwner.toLowerCase())) return false;
          if (fFather && !b.father.toLowerCase().includes(fFather.toLowerCase())) return false;
          if (fPsid && !b.psid.includes(fPsid)) return false;
          return true;
        });
        setBills(filtered);
        setBillsTotal(filtered.length);
      } catch (err) {
        pushToast('error', err instanceof Error ? err.message : 'Failed to load bills');
      } finally {
        setBillsLoading(false);
      }
    },
    [
      apiFetch,
      authToken,
      buildFilterQs,
      fDistricts,
      fFather,
      fKhata,
      fOwner,
      fPsid,
      fSeasons,
      fStatuses,
      fTehsils,
      fVillages,
      fYears,
      pushToast,
    ]
  );

  const loadReports = useCallback(async () => {
    if (navigator.onLine && authToken) {
      try {
        const rep = await apiFetch<ReportsData>('/api/reports/summary');
        setReports(rep);
        await OfflineStore.setMeta('last_report', rep);
        return;
      } catch {
        // fallback to cache
      }
    }
    const cached = await OfflineStore.getMeta<ReportsData>('last_report');
    if (cached) setReports(cached);
  }, [apiFetch, authToken]);

  const loadImportHistory = useCallback(async () => {
    if (!navigator.onLine || !authToken) return;
    try {
      const res = await apiFetch<{ items: ImportLog[] }>('/api/imports');
      setImportHistory(res.items);
    } catch {
      // ignore
    }
  }, [apiFetch, authToken]);

  const loadAdmin = useCallback(async () => {
    if (!navigator.onLine || !authToken || user?.role !== 'admin') return;
    try {
      const [uRes, cfgRes, bRes] = await Promise.all([
        apiFetch<{ items: User[] }>('/api/admin/users'),
        apiFetch<{
          eabiana_api_url: string;
          eabiana_api_key_set: boolean;
          eabiana_api_timeout: string;
        }>('/api/admin/settings'),
        apiFetch<{ items: BackupFileItem[] }>('/api/admin/backups'),
      ]);
      setUsersList(uRes.items);
      setCfgUrl(cfgRes.eabiana_api_url || '');
      setCfgKeySet(Boolean(cfgRes.eabiana_api_key_set));
      setCfgKey('');
      setCfgTimeout(cfgRes.eabiana_api_timeout || '12');
      setBackups(bRes.items);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load admin data');
    }
  }, [apiFetch, authToken, pushToast, user?.role]);

  const syncOfflineQueue = useCallback(async () => {
    if (!navigator.onLine || !authToken) return;
    const ops = await OfflineStore.getQueue();
    if (ops.length === 0) return;
    try {
      const res = await apiFetch<{ applied: number; errors: { error: string }[] }>(
        '/api/bills/sync',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ops }),
        }
      );
      await OfflineStore.clearQueue();
      await refreshQueueCount();
      await loadBills();
      await loadReports();
      pushToast('success', `Synced ${res.applied} offline change(s).`);
    } catch (err) {
      pushToast('error', `Sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [apiFetch, authToken, loadBills, loadReports, pushToast, refreshQueueCount]);

  // Bootstrap workspace data once authenticated
  useEffect(() => {
    if (!user || !authToken) return;
    loadLocations();
    loadBills(true);
    loadReports();
    if (user.role === 'admin') {
      loadAdmin();
    }
  }, [user, authToken, loadLocations, loadBills, loadReports, loadAdmin]);

  // Auto-sync when back online
  useEffect(() => {
    if (isOnline && authToken && queueCount > 0) {
      syncOfflineQueue();
    }
  }, [isOnline, authToken, queueCount, syncOfflineQueue]);

  // Auth handlers
  const handleSetupAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: loginUsername,
          full_name: loginFullName,
          password: loginPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Setup failed');
      setAuthToken(data.token);
      setUser(data.user);
      setNeedsSetup(false);
      setLoginPassword('');
      await OfflineStore.setMeta('user', data.user);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Setup failed');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUsername, password: loginPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Invalid credentials');
      setAuthToken(data.token);
      setUser(data.user);
      setLoginPassword('');
      await OfflineStore.setMeta('user', data.user);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      if (authToken) {
        await apiFetch('/api/auth/logout', { method: 'POST' });
      }
    } catch {
      // ignore
    }
    await OfflineStore.setMeta('user', null);
    setAuthToken(null);
    setUser(null);
    setActiveTab('dashboard');
  };

  // Switch tabs & lazy-refresh
  const switchTab = (tab: TabKey) => {
    setActiveTab(tab);
    setSidebarOpen(false);
    if (tab === 'dashboard' || tab === 'reports') loadReports();
    if (tab === 'import') loadImportHistory();
    if (tab === 'payments') loadBills();
    if (tab === 'admin' && user?.role === 'admin') loadAdmin();
  };

  // Save or create bill
  const handleSaveBill = async (data: Partial<Bill>, id?: number) => {
    if (navigator.onLine && authToken) {
      try {
        await apiFetch(id ? `/api/bills/${id}` : '/api/bills', {
          method: id ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        });
        setBillModalOpen(false);
        await loadBills();
        await loadReports();
        pushToast('success', id ? 'Record updated.' : 'Record added.');
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Save failed';
        if (!msg.toLowerCase().includes('fetch')) {
          pushToast('error', msg);
          return;
        }
      }
    }
    await OfflineStore.enqueueOp({
      action: id ? 'update' : 'create',
      id: id ?? null,
      data,
    });
    await refreshQueueCount();
    setBillModalOpen(false);
    await loadBills();
    pushToast('info', 'Saved to offline queue. Will sync when online.');
  };

  // Bulk delete
  const handleDeleteSelected = () => {
    if (selectedBillIds.length === 0) return;
    setConfirmState({
      title: 'Delete Selected Records',
      message: `Are you sure you want to permanently delete ${selectedBillIds.length} selected bill record(s)?`,
      confirmLabel: 'Delete Records',
      danger: true,
      onConfirm: async () => {
        if (navigator.onLine && authToken) {
          try {
            await apiFetch('/api/bills/bulk-delete', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ids: selectedBillIds }),
            });
            setSelectedBillIds([]);
            await loadBills();
            await loadReports();
            pushToast('success', 'Selected records deleted.');
            return;
          } catch {
            // fallback offline
          }
        }
        for (const id of selectedBillIds) {
          await OfflineStore.enqueueOp({ action: 'delete', id });
        }
        setSelectedBillIds([]);
        await refreshQueueCount();
        await loadBills();
        pushToast('info', 'Deletions queued for offline sync.');
      },
    });
  };

  // Authenticated Blob downloads (Excel, PDF, DB Backup) without window.open
  const downloadAuthenticatedFile = async (url: string, filename: string) => {
    try {
      const res = await fetch(url, {
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(errText || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Download failed');
    }
  };

  const handleViewOriginalPdf = async (bill: Bill) => {
    try {
      const res = await fetch(`/api/bills/${bill.id}/original-pdf`, {
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
      });
      if (!res.ok) {
        const ct = res.headers.get('content-type') || '';
        const errData = ct.includes('application/json') ? await res.json() : null;
        throw new Error(errData?.detail || 'Original PDF page not available');
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      if (pdfModalUrl) URL.revokeObjectURL(pdfModalUrl);
      setPdfModalUrl(objUrl);
      setPdfModalPsid(bill.psid);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load PDF');
    }
  };

  // Inspect Page 1 of selected PDF to auto-fill District, Tehsil, and Village
  const handleSelectImportPdf = async (file: File | null) => {
    setImpFile(file);
    setImpDetected(null);
    if (!file) return;

    setImpDetecting(true);
    try {
      const info = await inspectPdfMetadata(file);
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

      const fallbackVillage = file.name.replace(/\.pdf$/i, '').trim();
      setImpVillage(info.village || fallbackVillage);
    } catch {
      const fallbackVillage = file.name.replace(/\.pdf$/i, '').trim();
      if (fallbackVillage) setImpVillage((prev) => prev || fallbackVillage);
    } finally {
      setImpDetecting(false);
    }
  };

  // Import PDF submit
  const handleImportPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!impFile) {
      pushToast('error', 'Please select a PDF file.');
      return;
    }
    setImporting(true);
    setImportSummary(null);
    const fd = new FormData();
    fd.append('district', impDistrict);
    fd.append('tehsil', impTehsil);
    fd.append('village', impVillage);
    fd.append('allow_reimport', impReimport ? 'true' : 'false');
    fd.append('file', impFile);

    try {
      const res = await apiFetch<{
        filename: string;
        pages: number;
        added: number;
        duplicates: number;
        errors: number;
        failed_pages: FailedPageInfo[];
      }>('/api/import-pdf', { method: 'POST', body: fd });
      setImportSummary(res);
      pushToast(
        res.errors > 0 ? 'info' : 'success',
        `Imported ${res.added} bills from ${res.pages} pages (${res.duplicates} duplicates skipped, ${res.errors} errors).`
      );
      await loadBills();
      await loadLocations();
      await loadImportHistory();
      await loadReports();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Import failed');
    } finally {
      setImporting(false);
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
      const res = await apiFetch<{
        message: string;
        checked: number;
        paid: number;
        unpaid: number;
        failed: number;
      }>('/api/payments/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selectedPayIds }),
      });
      setPayNotice(
        `${res.message} (Checked: ${res.checked}, Paid: ${res.paid}, Unpaid: ${res.unpaid}, Failed: ${res.failed})`
      );
      await loadBills();
      await loadReports();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Payment check failed');
    } finally {
      setCheckingPayments(false);
    }
  };

  const handleManualStatusUpdate = async (
    id: number,
    status: PaymentStatus,
    paymentDate = '',
    paymentMethod = ''
  ) => {
    try {
      await apiFetch('/api/payments/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          payment_status: status,
          payment_date: paymentDate,
          payment_method: paymentMethod,
        }),
      });
      setManualPayBill(null);
      await loadBills();
      await loadReports();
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
    const fd = new FormData();
    fd.append('district', recDistrict);
    fd.append('tehsil', recTehsil);
    fd.append('village', recVillage);
    fd.append('year', recYear);
    fd.append('season', recSeason);
    fd.append('file', recFile);

    try {
      const res = await apiFetch<{
        excel_paid: number;
        excel_unpaid: number;
        matched_paid: number;
        matched_unpaid: number;
        possible_paid: number;
      }>('/api/payments/reconcile-excel', { method: 'POST', body: fd });
      const msg = `Portal Rows -> Paid: ${res.excel_paid}, Unpaid: ${res.excel_unpaid} | Local Matched -> Paid: ${res.matched_paid}, Unpaid: ${res.matched_unpaid}, Possible Paid: ${res.possible_paid}`;
      setRecResult(msg);
      pushToast('success', 'Portal reconciliation completed.');
      await loadBills();
      await loadReports();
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
    try {
      await apiFetch('/api/locations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          district: locDistrict,
          tehsil: locTehsil,
          village: locVillage,
        }),
      });
      setLocDistrict('');
      setLocTehsil('');
      setLocVillage('');
      await loadLocations();
      pushToast('success', 'Location added.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to add location');
    }
  };

  const handleSaveApiSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eabiana_api_url: cfgUrl,
          eabiana_api_key: cfgKey,
          eabiana_api_timeout: cfgTimeout,
        }),
      });
      if (cfgKey) setCfgKeySet(true);
      setCfgKey('');
      pushToast('success', 'API settings saved.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to save API settings');
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: newUsername,
          full_name: newFullName,
          password: newPassword,
          role: newRole,
        }),
      });
      setNewUsername('');
      setNewFullName('');
      setNewPassword('');
      await loadAdmin();
      pushToast('success', 'User account created.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to create user');
    }
  };

  const handleToggleUser = async (uid: number, nextActive: number) => {
    try {
      await apiFetch(`/api/admin/users/${uid}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: nextActive }),
      });
      await loadAdmin();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Could not update user');
    }
  };

  const handleCreateBackup = async () => {
    try {
      const res = await apiFetch<{ name: string }>('/api/admin/backups', { method: 'POST' });
      await loadAdmin();
      pushToast('success', `Backup created: ${res.name}`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Backup failed');
    }
  };

  const handleRestoreBackup = () => {
    if (!restoreFile) {
      pushToast('error', 'Choose a .db backup file first.');
      return;
    }
    setConfirmState({
      title: 'Restore SQLite Database',
      message:
        'Restore database from this .db file? A PreRestore backup of the current database will be saved automatically first.',
      confirmLabel: 'Restore Database',
      danger: true,
      onConfirm: async () => {
        const fd = new FormData();
        fd.append('file', restoreFile);
        await apiFetch('/api/admin/restore', { method: 'POST', body: fd });
        setRestoreFile(null);
        await loadBills(true);
        await loadReports();
        await loadAdmin();
        pushToast('success', 'Database restored safely.');
      },
    });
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
    loadBills(true);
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
    const o = reports?.overall;
    return [
      { label: t.kpi_bills, value: (o?.total_bills ?? 0).toLocaleString() },
      { label: t.kpi_khatas, value: (o?.total_khatas ?? 0).toLocaleString() },
      { label: t.kpi_before, value: `Rs. ${Number(o?.total_before ?? 0).toLocaleString()}` },
      {
        label: t.kpi_paid,
        value: `${o?.paid_count ?? 0} · Rs. ${Number(o?.paid_amount ?? 0).toLocaleString()}`,
        tone: 'text-emerald-700',
      },
      {
        label: t.kpi_unpaid,
        value: `${o?.unpaid_count ?? 0} · Rs. ${Number(o?.unpaid_amount ?? 0).toLocaleString()}`,
        tone: 'text-red-700',
      },
      {
        label: t.kpi_failed,
        value: (o?.failed_count ?? 0).toLocaleString(),
        tone: 'text-amber-700',
      },
    ];
  }, [reports, t]);

  // ---------- Login / First-Run Setup View ----------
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

          <div className="mb-5">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {needsSetup ? t.setup_title : t.login_title}
            </h2>
            {needsSetup && <p className="mt-1 text-xs text-slate-600">{t.setup_desc}</p>}
          </div>

          <form
            onSubmit={needsSetup ? handleSetupAdmin : handleLogin}
            className="space-y-4"
          >
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {t.username}
              </label>
              <input
                required
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
              />
            </div>

            {needsSetup && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {t.full_name}
                </label>
                <input
                  required
                  value={loginFullName}
                  onChange={(e) => setLoginFullName(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {t.password}
              </label>
              <input
                required
                type="password"
                minLength={needsSetup ? 6 : 1}
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder={needsSetup ? 'Minimum 6 characters' : ''}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
              />
            </div>

            {loginError && (
              <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full rounded-md bg-[#14532D] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#166534] disabled:opacity-50"
            >
              {needsSetup ? t.create_admin : t.sign_in}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ---------- Main Authenticated Workspace ----------
  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Mobile sidebar backdrop */}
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
              {user.full_name} · {user.role}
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
        {/* Top Bar Contract: Breadcrumb/Title — Connection/Sync — Primary Language Toggle */}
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
                  {user.role !== 'viewer' && (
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

                {!reports || reports.by_village.length === 0 ? (
                  <div className="p-10 text-center">
                    <p className="text-sm font-medium text-slate-800">{t.empty_records_title}</p>
                    <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">
                      {t.empty_records_desc}
                    </p>
                    {user.role !== 'viewer' && (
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
                      Seasons & Status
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
                    onClick={() => loadBills()}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[#14532D] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#166534]"
                  >
                    <Filter className="h-3.5 w-3.5" />
                    {t.apply_filters}
                  </button>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {t.clear_filters}
                  </button>
                  {user.role !== 'viewer' && (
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
                    onClick={() => {
                      const qs = buildFilterQs(
                        selectedBillIds.length ? { ids: selectedBillIds.join(',') } : {}
                      );
                      downloadAuthenticatedFile(`/api/export/excel?${qs}`, 'Abiana_Records.xlsx');
                    }}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    {t.export_excel}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const qs = buildFilterQs(
                        selectedBillIds.length ? { ids: selectedBillIds.join(',') } : {}
                      );
                      downloadAuthenticatedFile(`/api/export/pdf?${qs}`, 'Abiana_Records.pdf');
                    }}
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
                  {user.role !== 'viewer' && selectedBillIds.length > 0 && (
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
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 text-xs text-slate-600">
                  <span className="font-mono-num font-medium">
                    {bills.length} / {billsTotal} records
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
                        {bills.map((r) => (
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
                                {user.role !== 'viewer' && (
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
                        ))}
                      </tbody>
                    </table>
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
                      Village (e.g. 130/9L)
                    </label>
                    <input
                      required
                      list="village-datalist"
                      value={impVillage}
                      onChange={(e) => setImpVillage(e.target.value)}
                      placeholder="130/9L"
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      PDF File
                    </label>
                    <input
                      ref={impFileInputRef}
                      required
                      type="file"
                      accept=".pdf"
                      onChange={(e) => handleSelectImportPdf(e.target.files?.[0] || null)}
                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  {(impDetecting || impDetected) && (
                    <div className="text-xs text-slate-600 sm:col-span-2 lg:col-span-4">
                      {impDetecting ? (
                        <span>Reading Page 1 details from PDF...</span>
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

                  <div className="flex justify-end sm:col-span-2">
                    <button
                      type="submit"
                      disabled={importing}
                      className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-[#14532D] px-5 py-2 text-sm font-medium text-white hover:bg-[#166534] disabled:opacity-50"
                    >
                      <Upload className="h-4 w-4" />
                      {importing ? 'Parsing PDF pages...' : t.import_btn}
                    </button>
                  </div>
                </form>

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
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">
                        Duplicates Skipped: {importSummary.duplicates}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num text-red-700">
                        Errors: {importSummary.errors}
                      </span>
                    </div>

                    {importSummary.failed_pages.length > 0 && (
                      <div className="mt-4 space-y-3">
                        <h3 className="text-xs font-semibold text-slate-900">
                          Failed Pages (Fix & Save Manually)
                        </h3>
                        {importSummary.failed_pages.map((fp) => (
                          <div
                            key={fp.page}
                            className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs"
                          >
                            <div className="mb-1.5 flex items-center justify-between">
                              <span className="font-semibold text-red-700">
                                Page {fp.page}: {fp.error}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setBillModalInitial({
                                    district: impDistrict,
                                    tehsil: impTehsil,
                                    village: impVillage,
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
                  onClick={loadReports}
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
                      {(reports?.by_season || []).map((s, idx) => (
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
                      {(reports?.by_district_tehsil || []).map((d, idx) => (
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
                      {(reports?.by_khata || []).map((k, idx) => (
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
                  {user.role !== 'viewer' && (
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
                    onClick={() => loadBills()}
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
                      {bills.map((r) => (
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
                              {user.role !== 'viewer' && (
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
                      ))}
                    </tbody>
                  </table>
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
                      disabled={reconciling}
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
                  className="grid grid-cols-1 gap-4 sm:grid-cols-4"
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
                      Bearer / API Key {cfgKeySet ? '(saved on server)' : ''}
                    </label>
                    <input
                      type="password"
                      value={cfgKey}
                      onChange={(e) => setCfgKey(e.target.value)}
                      placeholder={cfgKeySet ? 'Leave blank to keep existing' : ''}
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
                <h2 className="font-display mb-4 text-sm font-semibold text-slate-900">
                  {t.admin_users}
                </h2>
                <form
                  onSubmit={handleCreateUser}
                  className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-5"
                >
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Username
                    </label>
                    <input
                      required
                      value={newUsername}
                      onChange={(e) => setNewUsername(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Full Name
                    </label>
                    <input
                      required
                      value={newFullName}
                      onChange={(e) => setNewFullName(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Password
                    </label>
                    <input
                      required
                      type="password"
                      minLength={6}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Role
                    </label>
                    <select
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value as UserRole)}
                      className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="operator">Operator</option>
                      <option value="admin">Admin</option>
                      <option value="viewer">Viewer</option>
                    </select>
                  </div>
                  <div className="flex items-end">
                    <button
                      type="submit"
                      className="w-full whitespace-nowrap rounded-md bg-[#14532D] px-4 py-2 text-sm font-medium text-white hover:bg-[#166534]"
                    >
                      Create User
                    </button>
                  </div>
                </form>

                <div className="overflow-x-auto rounded-md border border-slate-200">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="px-4 py-2.5 text-start font-semibold">Username</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Full Name</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Role</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Active</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {usersList.map((u) => (
                        <tr key={u.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2 font-medium">{u.username}</td>
                          <td className="px-4 py-2">{u.full_name}</td>
                          <td className="px-4 py-2">{u.role}</td>
                          <td className="px-4 py-2">{u.is_active ? 'Yes' : 'No'}</td>
                          <td className="px-4 py-2">
                            <button
                              type="button"
                              onClick={() => handleToggleUser(u.id, u.is_active ? 0 : 1)}
                              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              {u.is_active ? 'Disable' : 'Enable'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-5">
                <h2 className="font-display mb-4 text-sm font-semibold text-slate-900">
                  {t.admin_backups}
                </h2>
                <div className="mb-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleCreateBackup}
                    className="whitespace-nowrap rounded-md bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534]"
                  >
                    Create Server Backup Now
                  </button>
                  <input
                    type="file"
                    accept=".db"
                    onChange={(e) => setRestoreFile(e.target.files?.[0] || null)}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleRestoreBackup}
                    className="whitespace-nowrap rounded-md bg-amber-600 px-4 py-2 text-xs font-medium text-white hover:bg-amber-700"
                  >
                    Restore From .db File
                  </button>
                </div>

                <div className="overflow-x-auto rounded-md border border-slate-200">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="px-4 py-2.5 text-start font-semibold">File</th>
                        <th className="px-4 py-2.5 text-end font-semibold">Size</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Modified</th>
                        <th className="px-4 py-2.5 text-start font-semibold">Download</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {backups.map((b) => (
                        <tr key={b.name} className="hover:bg-slate-50">
                          <td className="font-mono-num px-4 py-2">{b.name}</td>
                          <td className="font-mono-num px-4 py-2 text-end">
                            {Math.round(b.size / 1024)} KB
                          </td>
                          <td className="font-mono-num px-4 py-2">{b.modified}</td>
                          <td className="px-4 py-2">
                            <button
                              type="button"
                              onClick={() =>
                                downloadAuthenticatedFile(
                                  `/api/admin/backups/${encodeURIComponent(b.name)}`,
                                  b.name
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Download className="h-3 w-3" />
                              Download .db
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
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
