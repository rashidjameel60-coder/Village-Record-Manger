import type { Bill, ImportLog, LocationItem, OfflineOp, User } from '../types';

const DB_NAME = 'vrm_offline_db';
const DB_VER = 3;

export interface LocalUserRecord extends User {
  passwordHash: string;
}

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
      if (!db.objectStoreNames.contains('locations')) {
        db.createObjectStore('locations', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('imports')) {
        db.createObjectStore('imports', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('users')) {
        db.createObjectStore('users', { keyPath: 'uid' });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function waitTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

export const OfflineStore = {
  async putAllBills(items: Bill[]): Promise<void> {
    try {
      const db = await openDB();
      const tx = db.transaction('bills', 'readwrite');
      const store = tx.objectStore('bills');
      store.clear();
      for (const item of items) {
        const clone: Bill = { ...item, _importedAtRaw: undefined };
        store.put(clone);
      }
      await waitTx(tx);
    } catch {
      // ignore IndexedDB quota/storage errors
    }
  },

  async putBillsBatch(items: Bill[]): Promise<void> {
    if (items.length === 0) return;
    try {
      const db = await openDB();
      const tx = db.transaction('bills', 'readwrite');
      const store = tx.objectStore('bills');
      for (const item of items) {
        const clone: Bill = { ...item, _importedAtRaw: undefined };
        store.put(clone);
      }
      await waitTx(tx);
    } catch (err) {
      throw new Error(
        err instanceof Error ? err.message : 'Failed to save bills in local browser storage'
      );
    }
  },

  async deleteBillsBatch(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    try {
      const db = await openDB();
      const tx = db.transaction('bills', 'readwrite');
      const store = tx.objectStore('bills');
      for (const id of ids) {
        store.delete(id);
      }
      await waitTx(tx);
    } catch {
      // ignore
    }
  },

  async getAllBills(): Promise<Bill[]> {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const req = db.transaction('bills', 'readonly').objectStore('bills').getAll();
        req.onsuccess = () => resolve((req.result as Bill[]) || []);
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  },

  async getAllLocations(): Promise<LocationItem[]> {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const req = db.transaction('locations', 'readonly').objectStore('locations').getAll();
        req.onsuccess = () => resolve((req.result as LocationItem[]) || []);
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  },

  async putLocationsBatch(items: LocationItem[]): Promise<void> {
    if (items.length === 0) return;
    try {
      const db = await openDB();
      const tx = db.transaction('locations', 'readwrite');
      const store = tx.objectStore('locations');
      for (const item of items) {
        store.put(item);
      }
      await waitTx(tx);
    } catch {
      // ignore
    }
  },

  async getAllImports(): Promise<ImportLog[]> {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const req = db.transaction('imports', 'readonly').objectStore('imports').getAll();
        req.onsuccess = () => resolve((req.result as ImportLog[]) || []);
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  },

  async getImportById(id: string): Promise<ImportLog | null> {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const req = db.transaction('imports', 'readonly').objectStore('imports').get(id);
        req.onsuccess = () => resolve((req.result as ImportLog) || null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  },

  async putImportLog(log: ImportLog): Promise<void> {
    try {
      const db = await openDB();
      const tx = db.transaction('imports', 'readwrite');
      tx.objectStore('imports').put(log);
      await waitTx(tx);
    } catch {
      // ignore
    }
  },

  async getAllUsers(): Promise<LocalUserRecord[]> {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const req = db.transaction('users', 'readonly').objectStore('users').getAll();
        req.onsuccess = () => resolve((req.result as LocalUserRecord[]) || []);
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  },

  async getUserByUid(uid: string): Promise<LocalUserRecord | null> {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const req = db.transaction('users', 'readonly').objectStore('users').get(uid);
        req.onsuccess = () => resolve((req.result as LocalUserRecord) || null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  },

  async putUser(user: LocalUserRecord): Promise<void> {
    try {
      const db = await openDB();
      const tx = db.transaction('users', 'readwrite');
      tx.objectStore('users').put(user);
      await waitTx(tx);
    } catch {
      // ignore
    }
  },

  async deleteUser(uid: string): Promise<void> {
    try {
      const db = await openDB();
      const tx = db.transaction('users', 'readwrite');
      tx.objectStore('users').delete(uid);
      await waitTx(tx);
    } catch {
      // ignore
    }
  },

  async setMeta<T>(key: string, value: T): Promise<void> {
    try {
      const db = await openDB();
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put({ key, value });
      await waitTx(tx);
    } catch {
      // ignore
    }
  },

  async getMeta<T>(key: string): Promise<T | null> {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const req = db.transaction('meta', 'readonly').objectStore('meta').get(key);
        req.onsuccess = () =>
          resolve(req.result ? ((req.result as { value: T }).value ?? null) : null);
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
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
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const req = db.transaction('queue', 'readonly').objectStore('queue').getAll();
        req.onsuccess = () => resolve((req.result as OfflineOp[]) || []);
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  },

  async clearQueue(): Promise<void> {
    try {
      const db = await openDB();
      const tx = db.transaction('queue', 'readwrite');
      tx.objectStore('queue').clear();
      await waitTx(tx);
    } catch {
      // ignore
    }
  },

  async putPdfBlob(key: string, buffer: ArrayBuffer): Promise<void> {
    try {
      const db = await openDB();
      const tx = db.transaction('pdfBlobs', 'readwrite');
      tx.objectStore('pdfBlobs').put({ key, buffer, savedAt: Date.now() });
      await waitTx(tx);
    } catch {
      // ignore IndexedDB storage quota errors when caching large PDF batches
    }
  },

  async getPdfBlob(key: string): Promise<ArrayBuffer | null> {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        const req = db.transaction('pdfBlobs', 'readonly').objectStore('pdfBlobs').get(key);
        req.onsuccess = () => {
          const res = req.result as { buffer?: ArrayBuffer } | undefined;
          resolve(res?.buffer ?? null);
        };
        req.onerror = () => resolve(null);
      });
    } catch {
      return null;
    }
  },
};
