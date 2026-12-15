import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface WordBox {
  x: number;
  y: number;
  text: string;
}

export interface PdfInspectResult {
  district: string;
  tehsil: string;
  village: string;
  season: string;
  year: number | null;
  pageCount: number;
}

function norm(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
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

export async function inspectPdfMetadata(file: File): Promise<PdfInspectResult> {
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
  });

  const doc = await loadingTask.promise;
  try {
    const pageCount = doc.numPages;
    if (pageCount === 0) {
      return { district: '', tehsil: '', village: '', season: '', year: null, pageCount: 0 };
    }

    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1.0 });
    const w = viewport.width;
    const h = viewport.height;
    const content = await page.getTextContent();

    const words: WordBox[] = [];
    const lineBuckets = new Map<number, { x: number; text: string }[]>();

    for (const item of content.items) {
      if (!('str' in item) || !item.str) continue;
      const str = item.str;
      const xStart = Number(item.transform?.[4] ?? 0);
      const yBottom = Number(item.transform?.[5] ?? 0);
      const yTop = h - yBottom;
      const itemWidth = Math.max(Number(item.width ?? 0), str.length * 4);

      const lineKey = Math.round(yTop / 3) * 3;
      if (!lineBuckets.has(lineKey)) lineBuckets.set(lineKey, []);
      if (str.trim()) {
        lineBuckets.get(lineKey)!.push({ x: xStart, text: str.trim() });
      }

      const parts = str.split(/(\s+)/);
      let charOffset = 0;
      const totalChars = Math.max(str.length, 1);
      for (const part of parts) {
        if (part.trim()) {
          const wx = xStart + (charOffset / totalChars) * itemWidth;
          words.push({ x: wx, y: yTop, text: part.trim() });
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
    const fullText = textLines.join('\n');

    let district = rowText(words, h * 0.17, h * 0.209, w * 0.255, w * 0.45);
    let tehsil = rowText(words, h * 0.245, h * 0.281, w * 0.255, w * 0.45);
    let village = rowText(words, h * 0.209, h * 0.245, w * 0.45, w * 0.72);
    const seasonLine = rowText(words, h * 0.245, h * 0.281, w * 0.45, w * 0.72);

    // Fallback to line-offset layout if coordinate boxes missed any field
    if (!district || !tehsil || !village) {
      const lines = fullText
        .split(/\r?\n/)
        .map((x) => norm(x))
        .filter(Boolean);
      const psids = fullText.match(/(?<!\d)(\d{17})(?!\d)/g);
      const psid = psids?.[0];
      if (psid) {
        const exactIdx = lines.findIndex((x) => x === psid);
        if (exactIdx !== -1 && exactIdx + 10 < lines.length) {
          district = district || lines[exactIdx + 2] || '';
          tehsil = tehsil || lines[exactIdx + 3] || '';
          village = village || lines[exactIdx + 6] || '';
        }
      }
    }

    const seasonMatch = (seasonLine || fullText).match(/\b(Rabi|Kharif)\s+(20\d{2})\b/i);
    const season = seasonMatch
      ? seasonMatch[1][0].toUpperCase() + seasonMatch[1].slice(1).toLowerCase()
      : '';
    const year = seasonMatch ? Number(seasonMatch[2]) : null;

    return { district, tehsil, village, season, year, pageCount };
  } finally {
    await doc.cleanup();
    await loadingTask.destroy();
  }
}
