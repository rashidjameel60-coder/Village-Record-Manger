import type { Bill, OfflineOp } from '../types';

const DB_NAME = 'vrm_offline_db';
const DB_VER = 2;

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('bills')) {
        db.createObjectStore('bills', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('queue')) {
        db.createObjectStore('queue', { keyPath: 'qid', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('pdfBlobs')) {
        db.createObjectStore('pdfBlobs', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const OfflineStore = {
  async putAllBills(items: Bill[]): Promise<void> {
    const db = await openDB();
    const tx = db.transaction('bills', 'readwrite');
    const store = tx.objectStore('bills');
    store.clear();
    for (const item of items) {
      // Strip Firestore Timestamp objects so IndexedDB structured clone succeeds
      const clone: Bill = { ...item, _importedAtRaw: undefined };
      store.put(clone);
    }
    return new Promise((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  },

  async getAllBills(): Promise<Bill[]> {
    const db = await openDB();
    return new Promise((resolve) => {
      const req = db.transaction('bills', 'readonly').objectStore('bills').getAll();
      req.onsuccess = () => resolve((req.result as Bill[]) || []);
      req.onerror = () => resolve([]);
    });
  },

  async setMeta<T>(key: string, value: T): Promise<void> {
    const db = await openDB();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value });
  },

  async getMeta<T>(key: string): Promise<T | null> {
    const db = await openDB();
    return new Promise((resolve) => {
      const req = db.transaction('meta', 'readonly').objectStore('meta').get(key);
      req.onsuccess = () =>
        resolve(req.result ? ((req.result as { value: T }).value ?? null) : null);
      req.onerror = () => resolve(null);
    });
  },

  async enqueueOp(op: OfflineOp): Promise<void> {
    const db = await openDB();
    const qTx = db.transaction('queue', 'readwrite');
    qTx.objectStore('queue').add({ ...op, ts: Date.now() });

    const bTx = db.transaction('bills', 'readwrite');
    const bStore = bTx.objectStore('bills');
    if (op.action === 'delete' && op.id) {
      bStore.delete(op.id);
    } else if (op.action === 'update' && op.id && op.data) {
      const getReq = bStore.get(op.id);
      getReq.onsuccess = () => {
        if (getReq.result) {
          bStore.put({ ...getReq.result, ...op.data });
        }
      };
    } else if (op.action === 'create' && op.data?.psid) {
      bStore.put({ ...op.data, id: op.data.psid, _pending: true });
    }
  },

  async getQueue(): Promise<OfflineOp[]> {
    const db = await openDB();
    return new Promise((resolve) => {
      const req = db.transaction('queue', 'readonly').objectStore('queue').getAll();
      req.onsuccess = () => resolve((req.result as OfflineOp[]) || []);
      req.onerror = () => resolve([]);
    });
  },

  async clearQueue(): Promise<void> {
    const db = await openDB();
    const tx = db.transaction('queue', 'readwrite');
    tx.objectStore('queue').clear();
    return new Promise((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  },

  async putPdfBlob(key: string, buffer: ArrayBuffer): Promise<void> {
    const db = await openDB();
    const tx = db.transaction('pdfBlobs', 'readwrite');
    tx.objectStore('pdfBlobs').put({ key, buffer, savedAt: Date.now() });
    return new Promise((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  },

  async getPdfBlob(key: string): Promise<ArrayBuffer | null> {
    const db = await openDB();
    return new Promise((resolve) => {
      const req = db.transaction('pdfBlobs', 'readonly').objectStore('pdfBlobs').get(key);
      req.onsuccess = () => {
        const res = req.result as { buffer?: ArrayBuffer } | undefined;
        resolve(res?.buffer ?? null);
      };
      req.onerror = () => resolve(null);
    });
  },
};
