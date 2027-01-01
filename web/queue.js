function database() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("postmark", 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("pending")) {
        db.createObjectStore("pending", { keyPath: "tag" });
      }
      if (!db.objectStoreNames.contains("snapshots")) {
        db.createObjectStore("snapshots", { keyPath: "key" });
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function transact(storeName, mode, fn) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = fn(tx.objectStore(storeName));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onabort = () => reject(tx.error);
  });
}

export const enqueue = (row) =>
  transact("pending", "readwrite", (s) =>
    s.put({ ...row, status: row.status || "unsent" }),
  );
export const markStatus = (tag, status, error = null) =>
  transact("pending", "readwrite", (s) => {
    const getReq = s.get(tag);
    getReq.onsuccess = () => {
      if (getReq.result) {
        s.put({ ...getReq.result, status, error });
      }
    };
    return getReq;
  });
export const remove = (tag) =>
  transact("pending", "readwrite", (s) => s.delete(tag));
export const pending = () => transact("pending", "readonly", (s) => s.getAll());

export const saveSnapshot = (key, data) =>
  transact("snapshots", "readwrite", (s) =>
    s.put({ key, data, savedAt: new Date().toISOString() }),
  );
export const loadSnapshot = (key) =>
  transact("snapshots", "readonly", (s) => s.get(key));
