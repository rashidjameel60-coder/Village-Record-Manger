import type { Bill, OfflineOp } from '../types';

const DB_NAME = 'vrm_offline_db';
const DB_VER = 1;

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
      store.put(item);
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
    } else if (op.action === 'create' && op.data) {
      bStore.put({ ...op.data, id: -Date.now(), _pending: true });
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
};
