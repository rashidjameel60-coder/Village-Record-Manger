import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { Bill } from '../types';

interface ManualPaymentModalProps {
  open: boolean;
  bill: Bill | null;
  onClose: () => void;
  onConfirmPaid: (id: string, paymentDate: string, paymentMethod: string) => Promise<void>;
}

export function ManualPaymentModal({
  open,
  bill,
  onClose,
  onConfirmPaid,
}: ManualPaymentModalProps) {
  const [paymentDate, setPaymentDate] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setPaymentDate(bill?.payment_date || '');
      setPaymentMethod(bill?.payment_method || '');
    }
  }, [open, bill]);

  if (!open || !bill) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onConfirmPaid(bill.id, paymentDate, paymentMethod);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-xl">
        <div className="mb-4 flex items-center justify-between border-b border-slate-200 pb-3">
          <h3 className="font-display text-base font-semibold text-slate-900">
            Confirm Portal Payment Verification
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-4 text-sm text-slate-600">
          Confirm that you verified PSID{' '}
          <span className="font-mono-num font-semibold text-slate-900">{bill.psid}</span> ({bill.owner})
          as <strong className="text-emerald-700">PAID</strong> on the official e-Abiana portal.
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Payment Date (optional, if shown on portal)
            </label>
            <input
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              placeholder="DD/MM/YYYY"
              className="font-mono-num w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Payment Method (optional, e.g. ePay / Bank)
            </label>
            <input
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              placeholder="ePay Punjab / Bank"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-800 focus:outline-none focus:ring-1 focus:ring-emerald-800"
            />
          </div>
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-[#14532D] px-4 py-2 text-sm font-medium text-white hover:bg-[#166534] disabled:opacity-50"
            >
              Mark as Paid
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
