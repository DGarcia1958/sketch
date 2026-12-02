// Drawing library stored on the iPad in IndexedDB.
const DB_NAME = 'sketch-app';
const STORE = 'drawings';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    Promise.resolve(fn(store)).then((r) => { result = r; });
    t.oncomplete = () => { db.close(); resolve(result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const saveDrawing = (doc) => tx('readwrite', (s) => reqP(s.put(doc)));
export const getDrawing = (id) => tx('readonly', (s) => reqP(s.get(id)));
export const deleteDrawing = (id) => tx('readwrite', (s) => reqP(s.delete(id)));
export async function listDrawings() {
  const all = await tx('readonly', (s) => reqP(s.getAll()));
  return all.sort((a, b) => b.updated - a.updated);
}

// Ask the browser not to evict our data (honoured for Home Screen apps).
export function requestPersistence() {
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
}
