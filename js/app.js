// The gallery, settings and sync button. The drawing screen is in editor.js.
import * as db from "./store.js";
import { sync } from "./sync.js";
import { decode, fromB64 } from "./png.js";
import { MAX_SIDE, flatten, unsheet } from "./core.js";
import { $, el, toast, ask, field, para } from "./ui.js";
import { openEditor, saveNow } from "./editor.js";

// Offline use needs a secure address.
if (location.protocol === "http:" && !["localhost", "127.0.0.1"].includes(location.hostname)) location.protocol = "https:";

const START = ["#000000", "#ffffff", "#7f7f7f", "#ff0000", "#ff7f00", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#7f00ff", "#ff00ff", "#7f3f00"];
const ID = /^[a-z0-9]+(_[a-z0-9]+)*$/;
const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
let packs = [], docs = new Map(), slug = "", show = "all", sort = "group", closed = new Set(), busy = false, offline = false;

const isRemote = async () => { const s = await db.get("kv", "account"); return s?.repo && s?.token ? s : null; };

async function load() {
  packs = (await db.all("packs")).sort((a, b) => a.name.localeCompare(b.name));
  docs = new Map((await db.all("docs")).map((d) => [d.key, d]));
  for (const d of docs.values()) if (!packs.some((p) => p.slug === d.slug)) packs.push({ slug: d.slug, name: d.slug, sprites: [], palette: [] });
  if (!packs.some((p) => p.slug === slug)) slug = packs[0]?.slug || "";
}

async function draw() {
  await load();
  const last = await db.get("kv", "lastSync"), unsent = [...docs.values()].filter((d) => d.dirty).length;
  $("state").textContent = unsent ? `${unsent} to send` : last ? `Synced ${new Date(last).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : "";
  $("games").replaceChildren(...packs.map((p) => el("button", { textContent: p.name, attrs: { "aria-pressed": p.slug === slug }, onclick: () => { slug = p.slug; db.put("kv", "slug", slug); draw(); } })));
  for (const b of $("show").children) b.setAttribute("aria-pressed", b.dataset.v === show);
  const pack = packs.find((p) => p.slug === slug), find = $("find").value.trim().toLowerCase();
  const items = new Map((pack?.sprites || []).map((s) => [s.id, s]));
  for (const d of docs.values()) if (d.slug === slug) items.set(d.id, { ...items.get(d.id), ...d, group: groupOf(d.id) });
  const list = [...items.values()].map((s) => ({ s, done: !!(s.thumb || s.seed) }))
    .filter(({ s, done }) => s.id.includes(find) && (show === "all" || (show === "done") === done))
    .sort((a, b) => (sort === "last" ? (b.s.rev || 0) - (a.s.rev || 0) : sort === "size" ? b.s.w * b.s.h - a.s.w * a.s.h : 0) || a.s.id.localeCompare(b.s.id));
  $("sort").value = sort;
  const tile = ({ s, done }) => el("button", { className: (done ? "" : "todo ") + (s.dirty ? "unsent" : ""), onclick: () => edit(s.id) },
    el("span", { className: "pic" }, s.thumb || s.seed || s.guide ? el("img", { src: s.thumb || "data:image/png;base64," + (s.seed || s.guide), alt: "", loading: "lazy" }) : null),
    el("b", { textContent: s.id }),
    el("small", { textContent: `${s.w} × ${s.h}${s.frames > 1 ? `, ${s.frames} frames` : ""}${s.dirty ? " · not sent" : done ? "" : " · to draw"}` }),
    s.note ? el("small", { textContent: s.note }) : null);
  if (sort !== "group") $("sprites").replaceChildren(...list.map(tile));
  else $("sprites").replaceChildren(...groups().flatMap((g) => {
    const here = list.filter(({ s }) => (s.group || OTHER) === g), all = [...items.values()].filter((s) => (s.group || OTHER) === g), key = `${slug}/${g}`;
    if (!here.length) return [];
    // A search looks inside closed groups too.
    const shut = closed.has(key) && !find;
    return [el("button", { className: "group", attrs: { "aria-expanded": !shut }, onclick: () => { if (!closed.delete(key)) closed.add(key); db.put("kv", "closed", [...closed]); draw(); } },
      el("b", { textContent: g }), el("small", { textContent: `${all.filter((s) => s.thumb || s.seed).length} of ${all.length} drawn` })), ...shut ? [] : here.map(tile)];
  }));
  if (!list.length) $("sprites").append(para(packs.length ? "No sprites match." : "No templates yet. Open Settings to connect your art repo, then tap Sync. Or tap New sprite to try the editor now."));
  $("new").disabled = busy; $("sync").disabled = busy;
}

const OTHER = "Other";
// The laptop's list decides; a sprite it doesn't know has the group chosen on this device.
function groupOf(id) {
  const find = (i) => packs.find((p) => p.slug === slug)?.sprites.find((s) => s.id === i)?.group, d = docs.get(`${slug}/${id}`);
  return find(id) || d?.group || (d?.guideId && d.guideId !== id && (find(d.guideId) || docs.get(`${slug}/${d.guideId}`)?.group)) || OTHER;
}
function groups() {
  const known = (packs.find((p) => p.slug === slug)?.groups || []).filter((g) => g !== OTHER);
  const own = [...docs.values()].filter((d) => d.slug === slug).map((d) => groupOf(d.id)).filter((g) => g !== OTHER);
  return [...new Set([...known, ...own]), OTHER];
}

const palette = async () => {
  const p = (await db.get("kv", "palettes") || {})[slug]?.colours || packs.find((q) => q.slug === slug)?.palette;
  return p?.length ? p : START;
};

async function edit(id, fresh) {
  if (busy) return;
  const key = `${slug}/${id}`, t = packs.find((p) => p.slug === slug)?.sprites.find((s) => s.id === id);
  let doc = docs.get(key), frames = doc && await db.get("pixels", key);
  if (!doc || !frames) {
    const s = fresh || t;
    doc = { key, slug, id, w: s.w, h: s.h, kind: s.kind || "still", fps: s.fps || 8, loop: s.loop !== false, layers: [{ name: "Layer 1", visible: true }], rev: 0, guideId: s.guideId || id, ...(s.group && s.group !== OTHER ? { group: s.group } : {}) };
    if (s.seed) {
      const img = await decode(fromB64(s.seed));
      // hard edges only: a half-transparent pixel becomes solid or empty
      for (let i = 0; i < img.px.length; i++) img.px[i] = img.px[i] >>> 31 ? (img.px[i] | 0xff000000) >>> 0 : 0;
      frames = unsheet(img.px, s.w, s.h, s.frames || 1, 1);
    } else frames = fresh?.pixels || Array.from({ length: s.frames || 1 }, () => [new Uint32Array(s.w * s.h)]);
  }
  const g = packs.find((p) => p.slug === slug)?.sprites.find((s) => s.id === doc.guideId)?.guide;
  const saved = (await db.get("kv", "refs") || {})[key], ref = saved && await reference(saved.key).catch(() => null);
  $("gallery").hidden = true;
  await openEditor({ doc, ref: ref && { ...saved, ...ref }, chooseRef: () => chooseRef(key),
    saveRef: async (r) => { const all = await db.get("kv", "refs") || {}; if (r) all[key] = r; else delete all[key]; await db.put("kv", "refs", all); },
    frames, guide: g ? "data:image/png;base64," + g : "", palette: await palette(), isNew: !!fresh,
    savePalette: async (colours) => { const all = await db.get("kv", "palettes") || {}; all[doc.slug] = { ...all[doc.slug], colours, dirty: true }; await db.put("kv", "palettes", all); },
    animate, remove, next: (s) => edit(s.id, s), close: async () => { $("gallery").hidden = false; await draw(); } });
}

const taken = (id) => docs.has(`${slug}/${id}`) || packs.find((p) => p.slug === slug)?.sprites.some((s) => s.id === id);

// Another sprite to draw over: its flattened frames, or null if it is gone.
async function reference(key) {
  const d = docs.get(key), frames = d && await db.get("pixels", key);
  if (frames) return { key, id: d.id, w: d.w, h: d.h, frames: frames.map((c) => flatten(c, d.layers, d.w, d.h)) };
  const cut = key.indexOf("/"), s = packs.find((p) => p.slug === key.slice(0, cut))?.sprites.find((q) => q.id === key.slice(cut + 1));
  if (!s?.seed) return null;
  const img = await decode(fromB64(s.seed));
  return { key, id: s.id, w: s.w, h: s.h, frames: unsheet(img.px, s.w, s.h, s.frames || 1, 1).map((c) => c[0]) };
}
async function chooseRef(self) {
  await load();
  let chosen = "";
  const grid = el("div", { id: "refs" }), game = el("select", { attrs: { "aria-label": "Game" } }, ...packs.map((p) => el("option", { value: p.slug, textContent: p.name })));
  const find = el("input", { type: "search", placeholder: "Find a sprite", autocomplete: "off", autocapitalize: "none", attrs: { "aria-label": "Find a sprite" } });
  const fill = () => {
    const items = new Map((packs.find((p) => p.slug === game.value)?.sprites || []).filter((s) => s.seed).map((s) => [s.id, "data:image/png;base64," + s.seed]));
    for (const d of docs.values()) if (d.slug === game.value && d.thumb) items.set(d.id, d.thumb);
    items.delete(self.startsWith(game.value + "/") ? self.slice(game.value.length + 1) : "");
    const ids = [...items.keys()].filter((id) => id.includes(find.value.trim().toLowerCase())).sort();
    grid.replaceChildren(...ids.map((id) => el("button", { type: "button", onclick: () => { chosen = `${game.value}/${id}`; $("dialog").close(); } }, el("img", { src: items.get(id), alt: "", loading: "lazy" }), id)));
    if (!ids.length) grid.append(para("No drawn sprites here."));
  };
  game.value = slug; game.onchange = fill; find.oninput = fill; fill();
  await ask("Draw over another sprite", [el("div", { className: "two" }, game, find), grid], [["Cancel", ""]]);
  return chosen ? reference(chosen) : null;
}

// A new animation that starts from one picture: <id>_<animation>.
async function animate(doc, pixels) {
  await load();
  const r = await ask("New animation", [para(`Makes a strip that starts with this picture. The still sprite stays as it is.`), field("Animation name", { name: "anim", placeholder: "walk", autocapitalize: "none" })],
    [["Cancel", ""], ["Create", "ok", true]], (f) => { const id = `${doc.id}_${f.anim.value.trim()}`; return !ID.test(id) ? "Use small letters, numbers and _ only." : taken(id) ? "That animation already exists." : ""; });
  if (r.value) return { id: `${doc.id}_${r.form.anim.value.trim()}`, w: doc.w, h: doc.h, kind: "anim", guideId: doc.guideId, pixels: [[pixels]] };
}

async function remove(doc) {
  const inPack = packs.find((p) => p.slug === doc.slug)?.sprites.some((s) => s.id === doc.id);
  const r = await ask(inPack ? "Start over?" : "Delete this sprite?", [para(inPack ? "Your drawing is deleted from this device, and from the art repo at the next sync. The template stays." : "It is deleted from this device, and from the art repo at the next sync.")], [["Keep it", ""], [inPack ? "Start over" : "Delete", "ok", true]]);
  if (!r.value) return false;
  if (doc.remoteSha) await db.put("kv", "deleted", [...new Set([...(await db.get("kv", "deleted") || []), doc.key])]);
  await db.dropDoc(doc.key);
  return true;
}

$("new").onclick = async () => {
  if (!slug) { packs = [{ slug: "sketches", name: "sketches", sprites: [], palette: [] }]; slug = "sketches"; }
  const r = await ask("New sprite", [field("Name", { name: "id", placeholder: "iron_ball", autocapitalize: "none" }),
    el("div", { className: "two" }, field("Width", { name: "w", type: "number", value: 128, inputMode: "numeric" }), field("Height", { name: "h", type: "number", value: 128, inputMode: "numeric" })),
    el("label", {}, "Group", el("select", { name: "group" }, ...groups().map((g) => el("option", { value: g, textContent: g, selected: g === OTHER })))),
    el("label", { className: "row" }, el("input", { type: "checkbox", name: "anim" }), "Animated (square frames)")],
  [["Cancel", ""], ["Create", "ok", true]], (f) => {
    const id = f.id.value.trim(), w = +f.w.value, h = +f.h.value;
    if (!ID.test(id)) return "Name: use small letters, numbers and _ only.";
    if (taken(id)) return "There is already a sprite with that name.";
    if (![w, h].every((n) => Number.isInteger(n) && n > 0 && n <= MAX_SIDE)) return `Width and height go from 1 to ${MAX_SIDE}.`;
    if (f.anim.checked && w !== h) return "Animated sprites need square frames: use the same width and height.";
  });
  if (r.value) edit(r.form.id.value.trim(), { w: +r.form.w.value, h: +r.form.h.value, kind: r.form.anim.checked ? "anim" : "still", group: r.form.group.value });
};

$("settings").onclick = async () => {
  const a = await db.get("kv", "account") || {}, kept = await navigator.storage?.persisted?.() ?? false;
  const cache = (await caches.keys()).find((k) => k.startsWith("pixel-desk-")), used = (await navigator.storage?.estimate?.())?.usage || 0;
  const finger = await db.get("kv", "finger");
  const r = await ask("Settings", [
    field("Art repo (owner/name)", { name: "repo", value: a.repo || "", placeholder: "name/art-repo", autocapitalize: "none", spellcheck: false }),
    field("GitHub token (only for that repo, Contents: Read and write)", { name: "token", type: "password", value: a.token || "" }),
    el("label", { className: "row" }, el("input", { type: "checkbox", name: "finger", checked: !!finger }), "Draw with a finger too (no Pencil)"),
    para(`Works offline: ${offline ? `yes, version ${cache?.split("-").pop()}` : "not yet, open it once with a connection"}`),
    para(`Opened from the Home Screen: ${installed ? "yes" : "no"}`),
    para(`Storage: ${(used / 1e6).toFixed(1)} MB used, ${kept ? "protected from automatic clean-up" : "not protected yet"}`),
  ], [["Cancel", ""], ["Save", "ok", true]], (f) => f.repo.value.trim() && !/^[\w.-]+\/[\w.-]+$/.test(f.repo.value.trim()) ? "The repo looks like owner/name." : "");
  if (!r.value) return;
  await db.put("kv", "account", { repo: r.form.repo.value.trim(), token: r.form.token.value.trim() });
  await db.put("kv", "finger", r.form.finger.checked);
  toast("Saved");
};

$("sync").onclick = async () => {
  const account = await isRemote();
  if (!account) return $("settings").click();
  busy = true; await draw();
  try {
    const n = await sync(account, async (d) => (await ask(`${d.id} changed in two places`, [para("This drawing has changes here and a newer version in the art repo. Which one do you want to keep?")], [["Use the repo's", "theirs"], ["Keep mine", "mine", true]])).value === "theirs" ? "theirs" : "mine", (s) => { $("state").textContent = s; });
    toast(n.up || n.down || n.packs || n.gone ? `Sent ${n.up}, received ${n.down}${n.gone ? `, deleted ${n.gone}` : ""}${n.packs ? ", templates updated" : ""}` : "Everything is up to date");
  } catch (e) {
    await ask("Sync didn't finish", [para(e.message)], [["OK", "", true]]);
  }
  busy = false; await draw();
};

$("find").oninput = draw;
$("sort").onchange = (e) => { sort = e.target.value; db.put("kv", "sort", sort); draw(); };
$("show").onclick = (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { show = v; draw(); } };

// Offline copy, and updates that wait until you say so.
if ("serviceWorker" in navigator) {
  let reload = false;
  const offer = (w) => {
    if (!navigator.serviceWorker.controller) return;
    const n = $("notice");
    n.replaceChildren("A new version of Pixel Desk is ready. ", el("button", { textContent: "Update", onclick: async () => { await saveNow(); reload = true; w.postMessage("update"); } }));
    n.hidden = false;
  };
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (reload) location.reload(); });
  navigator.serviceWorker.register("sw.js").then((reg) => {
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener("updatefound", () => { const w = reg.installing; w.addEventListener("statechange", () => { if (w.state === "installed") offer(w); }); });
    addEventListener("online", () => reg.update().catch(() => {}));
  }).catch(() => {});
  navigator.serviceWorker.ready.then(() => { offline = true; });
}
if (!installed && /iPad|iPhone|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) {
  $("notice").textContent = "Add this to your Home Screen before you draw: tap Share, then Add to Home Screen, and open it from there. Drawings made in this browser tab don't move over.";
  $("notice").hidden = false;
}
navigator.storage?.persist?.();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveNow(); });
addEventListener("pagehide", saveNow);
for (const t of ["gesturestart", "dblclick", "contextmenu"]) document.addEventListener(t, (e) => { if (e.target.tagName !== "INPUT") e.preventDefault(); });

slug = await db.get("kv", "slug") || "";
sort = await db.get("kv", "sort") || "group";
closed = new Set(await db.get("kv", "closed") || []);
await draw();
document.documentElement.dataset.ready = "1";
