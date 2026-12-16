import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument } from 'pdf-lib';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export function norm(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

export function digits(s: unknown): string {
  return String(s ?? '').replace(/\D/g, '');
}

export function money(s: unknown): number | null {
  const cleaned = String(s ?? '').replace(/,/g, '').trim();
  const m = cleaned.match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

export interface WordBox {
  x: number;
  y: number;
  text: string;
}

export interface ParsedBill {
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
}

export interface ExtractedPage {
  pageNumber: number;
  width: number;
  height: number;
  text: string;
  words: WordBox[];
}

export async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const hashBuf = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(hashBuf);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function rowText(
  words: WordBox[],
  yMin: number,
  yMax: number,
  xMin: number,
  xMax: number
): string {
  const picked = words.filter(
    (w) => w.x >= xMin && w.x < xMax && w.y >= yMin && w.y < yMax
  );
  picked.sort((a, b) => {
    const dy = Math.round(a.y * 10) / 10 - Math.round(b.y * 10) / 10;
    return dy !== 0 ? dy : a.x - b.x;
  });
  return norm(picked.map((w) => w.text).join(' '));
}

export function parseBillPageFallback(
  text: string,
  selectedDistrict: string,
  selectedTehsil: string,
  selectedVillage: string
): ParsedBill {
  const lines = text
    .split(/\r?\n/)
    .map((x) => norm(x))
    .filter(Boolean);

  const psidMatches = text.match(/(?<!\d)(\d{17})(?!\d)/g);
  if (!psidMatches || psidMatches.length === 0) {
    throw new Error('17-digit PSID not found');
  }
  const psid = psidMatches[0];

  const dates = text.match(/(?<!\d)(\d{2}\/\d{2}\/\d{4})(?!\d)/g) || [];
  const issueDate = dates[0] || '';
  const dueDate = dates[1] || '';

  const crop = text.match(/\b(Rabi|Kharif)\s+(20\d{2})\b/i);
  const stubRegex = new RegExp(
    `${psid}\\s+(\\d+)\\s+([A-Za-z0-9/\\-]+)\\s+(\\d{2}\\/\\d{2}\\/\\d{4})\\s+Rs\\.?\\s*([\\d,]+)`,
    'i'
  );
  const stub = text.match(stubRegex);

  const exactIdx = lines.findIndex((x) => x === psid);
  if (
    exactIdx !== -1 &&
    exactIdx + 10 < lines.length &&
    /\b(Rabi|Kharif)\s+20\d{2}\b/i.test(lines[exactIdx + 9])
  ) {
    const billNo = lines[exactIdx + 1];
    const khata = stub ? stub[2] : lines[exactIdx + 10];
    const nums = lines
      .filter(
        (x) =>
          x !== billNo &&
          x !== khata &&
          /^[\d,]+(?:\.\d+)?$/.test(x) &&
          digits(x).length <= 8
      )
      .map((x) => money(x))
      .filter((n): n is number => n !== null);

    const areaM = text.match(/\b(\d+\s+Kanal,\s*\d+\s+Marla)\b/i);
    const before = stub ? money(stub[4]) : null;
    const after = nums.length > 0 ? Math.max(...nums) : before;

    return {
      district: lines[exactIdx + 2] || selectedDistrict,
      tehsil: lines[exactIdx + 3] || selectedTehsil,
      village: selectedVillage || lines[exactIdx + 6] || '',
      year: crop ? Number(crop[2]) : null,
      season: crop ? crop[1][0].toUpperCase() + crop[1].slice(1).toLowerCase() : '',
      khata,
      owner: lines[exactIdx + 4] || '',
      father: lines[exactIdx + 7] || '',
      psid,
      issue_date: issueDate,
      due_date: stub ? stub[3] : dueDate,
      amount_before: before,
      amount_after: after,
      area: areaM ? norm(areaM[1]) : '',
      bill_number: billNo,
    };
  }

  throw new Error('PDF layout could not be parsed safely');
}

export function parseBillPageFromGeometry(
  text: string,
  words: WordBox[],
  w: number,
  h: number,
  selectedDistrict: string,
  selectedTehsil: string,
  selectedVillage: string
): ParsedBill {
  const psids = text.match(/(?<!\d)(\d{17})(?!\d)/g);
  if (!psids || psids.length === 0) {
    throw new Error('PSID (17 digits) not found');
  }
  const psid = psids[0];

  const dates = text.match(/(?<!\d)(\d{2}\/\d{2}\/\d{4})(?!\d)/g) || [];
  const issueDate = dates[0] || '';
  let dueDate = dates[1] || '';

  if (words.length > 0 && w > 0 && h > 0) {
    let billNo = rowText(words, h * 0.17, h * 0.209, 0, w * 0.255);
    const owner = rowText(words, h * 0.209, h * 0.245, 0, w * 0.255);
    let father = rowText(words, h * 0.245, h * 0.281, 0, w * 0.255);
    let khata = rowText(words, h * 0.281, h * 0.325, 0, w * 0.255);

    const pdfDistrict = rowText(words, h * 0.17, h * 0.209, w * 0.255, w * 0.45);
    const pdfTehsil = rowText(words, h * 0.245, h * 0.281, w * 0.255, w * 0.45);
    const pdfVillage = rowText(words, h * 0.209, h * 0.245, w * 0.45, w * 0.72);
    const seasonLine = rowText(words, h * 0.245, h * 0.281, w * 0.45, w * 0.72);

    for (const tok of [pdfTehsil, pdfDistrict]) {
      if (tok && father.endsWith(tok)) {
        father = father.slice(0, father.length - tok.length).trim();
      }
    }

    const stubRegex = new RegExp(
      `${psid}\\s+(\\d+)\\s+([A-Za-z0-9/\\-]+)\\s+(\\d{2}\\/\\d{2}\\/\\d{4})\\s+Rs\\.?\\s*([\\d,]+)`,
      'i'
    );
    const stub = text.match(stubRegex);
    let before: number | null = null;
    if (stub) {
      billNo = billNo || stub[1];
      khata = stub[2];
      dueDate = stub[3];
      before = money(stub[4]);
    } else {
      const summary = text.match(/(?:Rabi|Kharif)\s+20\d{2}\s+Rs\.?\s*([\d,]+)/i);
      before = summary ? money(summary[1]) : null;
    }

    const seasonSource = seasonLine || text;
    const seasonMatch = seasonSource.match(/\b(Rabi|Kharif)\s+(20\d{2})\b/i);
    const season = seasonMatch
      ? seasonMatch[1][0].toUpperCase() + seasonMatch[1].slice(1).toLowerCase()
      : '';
    const year = seasonMatch ? Number(seasonMatch[2]) : null;

    const areaM = text.match(/\b(\d+\s+Kanal,\s*\d+\s+Marla)\b/i);
    const area = areaM ? norm(areaM[1]) : '';

    const tailLines = text
      .split(/\r?\n/)
      .map((x) => norm(x))
      .filter(Boolean);
    const nums = tailLines
      .filter(
        (x) =>
          x !== billNo &&
          x !== khata &&
          /^[\d,]+(?:\.\d+)?$/.test(x) &&
          digits(x).length <= 8
      )
      .map((x) => money(x))
      .filter((n): n is number => n !== null);
    const after = nums.length > 0 ? Math.max(...nums) : before;

    if (owner && khata) {
      return {
        district: pdfDistrict || selectedDistrict,
        tehsil: pdfTehsil || selectedTehsil,
        village: selectedVillage || pdfVillage || '',
        year,
        season,
        khata,
        owner,
        father,
        psid,
        issue_date: issueDate,
        due_date: dueDate,
        amount_before: before,
        amount_after: after,
        area,
        bill_number: billNo,
      };
    }
  }

  return parseBillPageFallback(text, selectedDistrict, selectedTehsil, selectedVillage);
}

export async function extractPdfPagesBrowser(
  rawBuffer: ArrayBuffer,
  onProgress?: (done: number, total: number) => void
): Promise<ExtractedPage[]> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(rawBuffer.slice(0)),
    verbosity: 0,
  });
  const doc = await loadingTask.promise;
  const pages: ExtractedPage[] = [];

  try {
    const total = doc.numPages;
    const CONCURRENCY = 8;
    let completed = 0;

    for (let start = 1; start <= total; start += CONCURRENCY) {
      const end = Math.min(start + CONCURRENCY - 1, total);
      const batchNums: number[] = [];
      for (let p = start; p <= end; p++) batchNums.push(p);

      const batchPages = await Promise.all(
        batchNums.map(async (pageNum) => {
          const page = await doc.getPage(pageNum);
          try {
            const viewport = page.getViewport({ scale: 1.0 });
            const content = await page.getTextContent();

            const words: WordBox[] = [];
            const lineBuckets: Map<number, { x: number; text: string }[]> = new Map();

            for (const item of content.items) {
              if (!('str' in item) || !item.str) continue;
              const str = item.str;
              const xStart = Number(item.transform?.[4] ?? 0);
              const yBottom = Number(item.transform?.[5] ?? 0);
              const yTop = viewport.height - yBottom;
              const itemWidth = Math.max(Number(item.width ?? 0), str.length * 4);

              const lineKey = Math.round(yTop / 3) * 3;
              let bucket = lineBuckets.get(lineKey);
              if (!bucket) {
                bucket = [];
                lineBuckets.set(lineKey, bucket);
              }
              const trimmed = str.trim();
              if (trimmed) {
                bucket.push({ x: xStart, text: trimmed });
              }

              const parts = str.split(/(\s+)/);
              let charOffset = 0;
              const totalChars = Math.max(str.length, 1);
              for (const part of parts) {
                const pt = part.trim();
                if (pt) {
                  const wx = xStart + (charOffset / totalChars) * itemWidth;
                  words.push({ x: wx, y: yTop, text: pt });
                }
                charOffset += part.length;
              }
            }

            const sortedY = Array.from(lineBuckets.keys()).sort((a, b) => a - b);
            const textLines = sortedY.map((yk) => {
              const items = lineBuckets.get(yk)!;
              items.sort((a, b) => a.x - b.x);
              return items.map((it) => it.text).join(' ');
            });

            return {
              pageNumber: pageNum,
              width: viewport.width,
              height: viewport.height,
              text: textLines.join('\n'),
              words,
            };
          } finally {
            page.cleanup();
          }
        })
      );

      pages.push(...batchPages);
      completed += batchPages.length;
      onProgress?.(completed, total);
    }
  } finally {
    await doc.cleanup();
    await loadingTask.destroy();
  }

  return pages;
}

export async function extractSinglePageFromBuffer(
  rawBytes: ArrayBuffer,
  pageNum: number
): Promise<Uint8Array> {
  const srcDoc = await PDFDocument.load(rawBytes);
  const idx = Number(pageNum) - 1;
  if (idx < 0 || idx >= srcDoc.getPageCount()) {
    throw new Error('Source page out of range');
  }
  const outDoc = await PDFDocument.create();
  const [copied] = await outDoc.copyPages(srcDoc, [idx]);
  outDoc.addPage(copied);
  return await outDoc.save();
}
