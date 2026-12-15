import React from 'react';
import { Download, X } from 'lucide-react';

interface OriginalPdfModalProps {
  open: boolean;
  pdfUrl: string | null;
  psid: string;
  onClose: () => void;
}

export function OriginalPdfModal({
  open,
  pdfUrl,
  psid,
  onClose,
}: OriginalPdfModalProps) {
  if (!open || !pdfUrl) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex h-[88vh] w-full max-w-4xl flex-col rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Original Scanned Bill Page
            </h3>
            <p className="font-mono-num text-xs text-slate-500">PSID: {psid}</p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={pdfUrl}
              download={`Original_Bill_${psid}.pdf`}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              Download PDF
            </a>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 bg-slate-100 p-2">
          <iframe
            src={pdfUrl}
            title={`Original Bill ${psid}`}
            className="h-full w-full rounded border border-slate-200 bg-white"
          />
        </div>
      </div>
    </div>
  );
}
