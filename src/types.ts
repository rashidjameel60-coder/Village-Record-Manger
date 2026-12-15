export type UserRole = 'admin' | 'operator' | 'viewer' | 'pending';

export interface User {
  uid: string;
  displayName: string;
  email?: string;
  role: UserRole;
  isActive: boolean;
  createdAt?: string;
}

export type PaymentStatus =
  | 'Unverified'
  | 'Paid'
  | 'Unpaid'
  | 'Verification Failed'
  | 'Possible Paid';

export interface Bill {
  id: string; // Firestore document ID = sanitized PSID
  district: string;
  tehsil: string;
  village: string;
  year: number | null;
  season: string;
  khata: string;
  owner: string;
  father: string;
  psid: string;
  issue_date: string;
  due_date: string;
  amount_before: number | null;
  amount_after: number | null;
  area: string;
  bill_number: string;
  payment_status: PaymentStatus;
  payment_date: string;
  payment_method: string;
  verification_note: string;
  verified_at: string;
  source_pdf: string; // PDF SHA-256 or filename tag
  source_page: number | null;
  createdBy: string;
  imported_at?: string;
  updated_at?: string;
  _importedAtRaw?: unknown;
  _pending?: boolean;
}

export interface LocationItem {
  id: string;
  district: string;
  tehsil: string;
  village: string;
  createdBy: string;
}

export interface LocationsResponse {
  districts: Record<string, string[]>;
  locations: LocationItem[];
  bill_villages: { district: string; tehsil: string; village: string }[];
}

export interface BillsFacets {
  districts: string[];
  tehsils: string[];
  villages: string[];
  years: string[];
  seasons: string[];
}

export interface ImportLog {
  id: string; // sha256
  sha256: string;
  filename: string;
  district: string;
  tehsil: string;
  village: string;
  imported_by: string;
  importedByUid: string;
  imported_at: string;
  pages: number;
  added: number;
  duplicates: number;
  errors: number;
}

export interface FailedPageInfo {
  page: number;
  error: string;
  snippet: string;
}

export interface ReportOverall {
  total_bills: number;
  total_khatas: number;
  total_before: number;
  total_after: number;
  paid_count: number;
  paid_amount: number;
  unpaid_count: number;
  unpaid_amount: number;
  failed_count: number;
  unverified_count: number;
}

export interface ReportsData {
  overall: ReportOverall;
  by_village: {
    district: string;
    tehsil: string;
    village: string;
    bills: number;
    khatas: number;
    amount_before: number;
    amount_after: number;
    paid: number;
    unpaid: number;
  }[];
  by_season: {
    year: number | null;
    season: string;
    bills: number;
    khatas: number;
    amount_before: number;
    paid: number;
    unpaid: number;
  }[];
  by_district_tehsil: {
    district: string;
    tehsil: string;
    bills: number;
    khatas: number;
    amount_before: number;
  }[];
  by_khata: {
    district: string;
    tehsil: string;
    village: string;
    khata: string;
    owners: string;
    bills: number;
    amount_before: number;
    paid: number;
    unpaid: number;
  }[];
}

export interface OfflineOp {
  qid?: number;
  action: 'create' | 'update' | 'delete';
  id?: string | null;
  data?: Partial<Bill>;
  ts?: number;
}
