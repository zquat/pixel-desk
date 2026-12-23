// Everything on the device, in IndexedDB:
//   docs    drawn sprites, without their pixels (key "<game>/<id>")
//   pixels  key -> frames[frame][layer] as Uint32Array
//   packs   templates per game, as the laptop sent them
//   kv      settings, palettes, sync state

let opening;
const open = () => opening ??= new Promise((ok, no) => {
  const r = indexedDB.open("pixel-desk", 1);
  r.onupgradeneeded = () => { for (const s of ["docs", "pixels", "packs", "kv"]) r.result.createObjectStore(s); };
  r.onsuccess = () => { r.result.onclose = () => { opening = null; }; r.result.onversionchange = () => { r.result.close(); opening = null; }; ok(r.result); };
  r.onerror = () => { opening = null; no(r.error); };
});

async function tx(stores, mode, work, again = true) {
  try {
    const db = await open();
    return await new Promise((ok, no) => {
      const t = db.transaction(stores, mode), r = work(t);
      t.oncomplete = () => ok(r?.result);
      t.onabort = t.onerror = () => no(t.error || new Error("Storage failed"));
    });
  } catch (e) {
    // Safari can drop the connection while the app sleeps: open it once more.
    if (!again || e.name !== "InvalidStateError") throw e;
    opening = null;
    return tx(stores, mode, work, false);
  }
}

export const get = (s, k) => tx([s], "readonly", (t) => t.objectStore(s).get(k));
export const all = (s) => tx([s], "readonly", (t) => t.objectStore(s).getAll());
export const put = (s, k, v) => tx([s], "readwrite", (t) => t.objectStore(s).put(v, k));
export const del = (s, k) => tx([s], "readwrite", (t) => t.objectStore(s).delete(k));

export const saveDoc = (doc, frames) => tx(["docs", "pixels"], "readwrite", (t) => { t.objectStore("docs").put(doc, doc.key); t.objectStore("pixels").put(frames, doc.key); });
export const dropDoc = (key) => tx(["docs", "pixels"], "readwrite", (t) => { t.objectStore("docs").delete(key); t.objectStore("pixels").delete(key); });

// Mark as synced, unless it was drawn on since `rev`.
export const markSynced = (key, rev, sha) => tx(["docs"], "readwrite", (t) => {
  const s = t.objectStore("docs"), r = s.get(key);
  r.onsuccess = () => { const d = r.result; if (d) s.put({ ...d, remoteSha: sha, dirty: d.rev !== rev }, key); };
});
