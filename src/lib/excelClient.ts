import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { Bill } from '../types';
import { norm } from './pdfClientParser';

export async function buildExcelBlob(rows: Bill[]): Promise<Blob> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Abiana Records', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const headers = [
    'District',
    'Tehsil',
    'Village',
    'Year',
    'Season',
    'Khata No',
    'Owner Name',
    'Father Name',
    'PSID',
    'Bill No',
    'Issue Date',
    'Due Date',
    'Amount Before Expiry',
    'Amount After Expiry',
    'Area',
    'Payment Status',
    'Payment Date',
    'Payment Method',
  ];

  const keys: (keyof Bill)[] = [
    'district',
    'tehsil',
    'village',
    'year',
    'season',
    'khata',
    'owner',
    'father',
    'psid',
    'bill_number',
    'issue_date',
    'due_date',
    'amount_before',
    'amount_after',
    'area',
    'payment_status',
    'payment_date',
    'payment_method',
  ];

  const headerRow = ws.addRow(headers);
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF14532D' },
    };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
  });

  const psidColIdx = keys.indexOf('psid') + 1;
  for (const r of rows) {
    const vals = keys.map((k) =>
      k === 'psid' ? String(r.psid || '') : (r[k] ?? '')
    );
    const added = ws.addRow(vals);
    added.getCell(psidColIdx).numFmt = '@';
  }

  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, rows.length + 1), column: headers.length },
  };

  ws.columns.forEach((col, idx) => {
    let maxLen = headers[idx]?.length || 10;
    col.eachCell?.({ includeEmpty: false }, (cell) => {
      const len = String(cell.value ?? '').length;
      if (len > maxLen) maxLen = len;
    });
    col.width = Math.min(34, Math.max(12, maxLen + 3));
  });

  const arrBuf = await wb.xlsx.writeBuffer();
  return new Blob([arrBuf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function buildPdfBlob(
  rows: Bill[],
  title = 'Village Abiana Records'
): Blob {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a3',
  });

  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(title, 10, 12);

  const head = [
    [
      'District',
      'Tehsil',
      'Village',
      'Year',
      'Season',
      'Khata',
      'Owner',
      'Father',
      'PSID',
      'Due Date',
      'Before',
      'After',
      'Status',
    ],
  ];

  const body = rows.map((r) => [
    String(r.district ?? ''),
    String(r.tehsil ?? ''),
    String(r.village ?? ''),
    String(r.year ?? ''),
    String(r.season ?? ''),
    String(r.khata ?? ''),
    String(r.owner ?? ''),
    String(r.father ?? ''),
    String(r.psid ?? ''),
    String(r.due_date ?? ''),
    r.amount_before != null ? String(r.amount_before) : '',
    r.amount_after != null ? String(r.amount_after) : '',
    String(r.payment_status ?? ''),
  ]);

  autoTable(doc, {
    startY: 16,
    head,
    body,
    margin: { left: 8, right: 8, top: 10, bottom: 10 },
    styles: {
      fontSize: 7.5,
      cellPadding: 2,
      valign: 'middle',
      textColor: [15, 23, 42],
    },
    headStyles: {
      fillColor: [20, 83, 45],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    alternateRowStyles: {
      fillColor: [240, 253, 244],
    },
  });

  return doc.output('blob');
}

function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(norm(field));
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(norm(field));
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(norm(field));
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

function parseHtmlTable(html: string): string[][] {
  const rows: string[][] = [];
  const trMatches = html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
  for (const tr of trMatches) {
    const cells: string[] = [];
    const tdRegex = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
    let m: RegExpExecArray | null;
    while ((m = tdRegex.exec(tr)) !== null) {
      const textOnly = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' '));
      cells.push(norm(textOnly));
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  return rows;
}

export async function parsePortalTable(
  rawBuffer: ArrayBuffer,
  filename: string
): Promise<string[][]> {
  const lower = (filename || '').toLowerCase();
  const decoder = new TextDecoder('utf-8');
  const sample = decoder.decode(rawBuffer.slice(0, 800)).toLowerCase();

  if (lower.endsWith('.csv')) {
    return parseCsvText(decoder.decode(rawBuffer));
  }
  if (sample.includes('<table') || sample.includes('<html')) {
    return parseHtmlTable(decoder.decode(rawBuffer));
  }

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(rawBuffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];

  const result: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals = row.values;
    if (Array.isArray(vals)) {
      result.push(vals.slice(1).map((v) => norm(v)));
    }
  });
  return result;
}
