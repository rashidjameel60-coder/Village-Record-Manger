import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { Bill, PaymentStatus } from '../types';

interface BillModalProps {
  open: boolean;
  initial: Partial<Bill> | null;
  saveLabel: string;
  cancelLabel: string;
  onClose: () => void;
  onSave: (data: Partial<Bill>, id?: string) => Promise<void>;
}

const EMPTY_FORM: Partial<Bill> = {
  district: '',
  tehsil: '',
  village: '',
  year: new Date().getFullYear(),
  season: 'Kharif',
  khata: '',
  owner: '',
  father: '',
  psid: '',
  bill_number: '',
  issue_date: '',
  due_date: '',
  amount_before: null,
  amount_after: null,
  area: '',
  payment_status: 'Unverified',
  payment_date: '',
  payment_method: '',
  verification_note: '',
};

export function BillModal({
  open,
  initial,
  saveLabel,
  cancelLabel,
  onClose,
  onSave,
}: BillModalProps) {
  const [form, setForm] = useState<Partial<Bill>>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(
        initial
          ? {
              ...EMPTY_FORM,
              ...initial,
            }
          : { ...EMPTY_FORM }
      );
    }
  }, [open, initial]);

  if (!open) return null;

  const isEdit = Boolean(initial && initial.id);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await onSave(form, initial?.id);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-lg border border-slate-200 bg-white p-6 shadow-xl">
        <div className="mb-5 flex items-center justify-between border-b border-slate-200 pb-3">
          <h3 className="font-display text-base font-semibold text-slate-900">
            {isEdit ? 'Edit / Correct Bill Record' : 'Add Manual Bill Record'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">District</label>
            <input
              required
              value={form.district || ''}
              onChange={(e) => setForm({ ...form, district: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Tehsil</label>
            <input
              required
              value={form.tehsil || ''}
              onChange={(e) => setForm({ ...form, tehsil: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Village</label>
            <input
              required
              value={form.village || ''}
              onChange={(e) => setForm({ ...form, village: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Year</label>
            <input
              type="number"
              min={1900}
              max={2100}
              value={form.year ?? ''}
              onChange={(e) =>
                setForm({ ...form, year: e.target.value ? Number(e.target.value) : null })
              }
              className="font-mono-num w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Season</label>
            <select
              value={form.season || 'Kharif'}
              onChange={(e) => setForm({ ...form, season: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            >
              <option value="Rabi">Rabi</option>
              <option value="Kharif">Kharif</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Khata No</label>
            <input
              value={form.khata || ''}
              onChange={(e) => setForm({ ...form, khata: e.target.value })}
              className="font-mono-num w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Owner Name</label>
            <input
              value={form.owner || ''}
              onChange={(e) => setForm({ ...form, owner: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Father Name</label>
            <input
              value={form.father || ''}
              onChange={(e) => setForm({ ...form, father: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              PSID (17 digits)
            </label>
            <input
              required
              readOnly={isEdit}
              value={form.psid || ''}
              onChange={(e) => setForm({ ...form, psid: e.target.value })}
              className={`font-mono-num w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800 ${
                isEdit ? 'bg-slate-100 text-slate-600' : 'bg-white'
              }`}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Bill Number</label>
            <input
              value={form.bill_number || ''}
              onChange={(e) => setForm({ ...form, bill_number: e.target.value })}
              className="font-mono-num w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Issue Date</label>
            <input
              value={form.issue_date || ''}
              onChange={(e) => setForm({ ...form, issue_date: e.target.value })}
              placeholder="DD/MM/YYYY"
              className="font-mono-num w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Due Date</label>
            <input
              value={form.due_date || ''}
              onChange={(e) => setForm({ ...form, due_date: e.target.value })}
              placeholder="DD/MM/YYYY"
              className="font-mono-num w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Amount Before</label>
            <input
              type="number"
              step="0.01"
              value={form.amount_before ?? ''}
              onChange={(e) =>
                setForm({
                  ...form,
                  amount_before: e.target.value ? Number(e.target.value) : null,
                })
              }
              className="font-mono-num w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Amount After</label>
            <input
              type="number"
              step="0.01"
              value={form.amount_after ?? ''}
              onChange={(e) =>
                setForm({
                  ...form,
                  amount_after: e.target.value ? Number(e.target.value) : null,
                })
              }
              className="font-mono-num w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Area</label>
            <input
              value={form.area || ''}
              onChange={(e) => setForm({ ...form, area: e.target.value })}
              placeholder="e.g. 12 Kanal, 4 Marla"
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Status</label>
            <select
              value={form.payment_status || 'Unverified'}
              onChange={(e) =>
                setForm({ ...form, payment_status: e.target.value as PaymentStatus })
              }
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            >
              <option value="Unverified">Unverified</option>
              <option value="Paid">Paid</option>
              <option value="Unpaid">Unpaid</option>
              <option value="Verification Failed">Verification Failed</option>
              <option value="Possible Paid">Possible Paid</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Payment Date</label>
            <input
              value={form.payment_date || ''}
              onChange={(e) => setForm({ ...form, payment_date: e.target.value })}
              placeholder="DD/MM/YYYY"
              className="font-mono-num w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Payment Method</label>
            <input
              value={form.payment_method || ''}
              onChange={(e) => setForm({ ...form, payment_method: e.target.value })}
              placeholder="e.g. ePay / Bank"
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-3">
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Verification Note
            </label>
            <input
              value={form.verification_note || ''}
              onChange={(e) => setForm({ ...form, verification_note: e.target.value })}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4 sm:col-span-2 lg:col-span-3">
            <button
              type="button"
              onClick={onClose}
              className="whitespace-nowrap rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="whitespace-nowrap rounded-md bg-[#14532D] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#166534] disabled:opacity-50"
            >
              {saveLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
