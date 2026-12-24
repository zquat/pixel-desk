// Two-way sync with a private GitHub repo, through GitHub's API.
//   packs/<game>.json            templates from the laptop (only read here)
//   sources/<game>/<id>.json/png the drawing with its layers and frames
//   sprites/<game>/<id>.png      the finished image or strip
//   palettes/<game>.json         the game's colours
import * as db from "./store.js";
import { encode, decode, toB64, fromB64 } from "./png.js";
import { flatten, strip, sheet, unsheet } from "./core.js";

const META = ["slug", "id", "w", "h", "kind", "fps", "loop", "layers", "rev", "guideId", "group"];
const text = (b64) => new TextDecoder().decode(fromB64(b64));
const pretty = (o) => toB64(new TextEncoder().encode(JSON.stringify(o, null, 1) + "\n"));

async function pool(items, work, n = 5) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await work(queue.shift()); }));
}

export async function thumbOf(frames, doc) {
  return "data:image/png;base64," + toB64(await encode(flatten(frames[0], doc.layers, doc.w, doc.h), doc.w, doc.h));
}

// choose(doc) resolves to "mine" or "theirs" when a drawing changed in both places.
export async function sync({ repo, token }, choose, say, tries = 3) {
  const api = async (path, body, method = body ? "POST" : "GET") => {
    let r;
    try {
      r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { method, cache: "no-store", body: body && JSON.stringify(body),
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } });
    } catch { throw new Error("No connection to GitHub. Your drawings are safe on this device."); }
    if (r.ok) return r.json();
    const e = new Error(r.status === 401 ? "GitHub did not accept the token. It may have expired: make a new one in Settings."
      : r.status === 404 || r.status === 403 ? "The token can't use that repo. Check the repo name, and that the token has Contents: Read and write."
      : `GitHub answered ${r.status}. Try again in a moment.`);
    e.status = r.status;
    throw e;
  };
  const blob = async (sha) => (await api(`git/blobs/${sha}`)).content;

  say("Looking for changes…");
  const head = (await api("git/ref/heads/main")).object.sha;
  const base = (await api(`git/commits/${head}`)).tree.sha;
  const listing = await api(`git/trees/${base}?recursive=1`);
  if (listing.truncated) throw new Error("The art repo has too many files to sync.");
  const remote = new Map(listing.tree.filter((f) => f.type === "blob").map((f) => [f.path, f.sha]));
  const counts = { down: 0, up: 0, packs: 0, gone: 0 };

  // templates
  const packShas = await db.get("kv", "packShas") || {};
  const packs = [...remote].filter(([p]) => /^packs\/[^/]+\.json$/.test(p));
  await pool(packs.filter(([p, sha]) => packShas[p] !== sha), async ([p, sha]) => {
    say("Getting templates…");
    const pack = JSON.parse(text(await blob(sha)));
    await db.put("packs", pack.slug, pack);
    packShas[p] = sha; counts.packs++;
  });
  for (const p of Object.keys(packShas)) if (!remote.has(p)) { delete packShas[p]; await db.del("packs", p.slice(6, -5)); }
  await db.put("kv", "packShas", packShas);

  // drawings
  const deleted = new Set(await db.get("kv", "deleted") || []);
  const local = new Map((await db.all("docs")).map((d) => [d.key, d]));
  const up = [], down = [];
  for (const [p, sha] of remote) {
    const key = p.match(/^sources\/(.+)\.json$/)?.[1];
    if (!key || deleted.has(key)) continue;
    const d = local.get(key);
    if (d?.remoteSha === sha) continue;
    if (d?.dirty && await choose(d) === "mine") continue;
    down.push([key, sha]);
  }
  const taking = new Set(down.map(([k]) => k));
  for (const d of local.values()) if (d.dirty && !taking.has(d.key)) up.push(d);
  await pool(down, async ([key, sha]) => {
    say("Getting drawings…");
    const meta = JSON.parse(text(await blob(sha)));
    const img = await decode(fromB64(await blob(remote.get(`sources/${key}.png`))));
    const frames = unsheet(img.px, meta.w, meta.h, img.w / meta.w, meta.layers.length);
    await db.saveDoc({ ...meta, key, frames: frames.length, dirty: false, remoteSha: sha, thumb: await thumbOf(frames, meta) }, frames);
    counts.down++;
  });

  // palettes
  const tree = [], after = [];
  const pals = await db.get("kv", "palettes") || {};
  for (const [p, sha] of remote) {
    const slug = p.match(/^palettes\/(.+)\.json$/)?.[1];
    if (slug && !pals[slug]?.dirty && pals[slug]?.sha !== sha) pals[slug] = { colours: JSON.parse(text(await blob(sha))), sha };
  }
  await db.put("kv", "palettes", pals);
  const add = async (path, content) => {
    const { sha } = await api("git/blobs", { content, encoding: "base64" });
    tree.push({ path, mode: "100644", type: "blob", sha });
    return sha;
  };
  for (const [slug, pal] of Object.entries(pals)) if (pal.dirty) {
    const sha = await add(`palettes/${slug}.json`, pretty(pal.colours));
    after.push(async () => {
      const now = await db.get("kv", "palettes");
      now[slug] = { ...now[slug], sha, dirty: String(now[slug].colours) !== String(pal.colours) };
      await db.put("kv", "palettes", now);
    });
  }

  let n = 0;
  await pool(up, async (d) => {
    say(`Sending drawings… ${++n} of ${up.length}`);
    const frames = await db.get("pixels", d.key), meta = Object.fromEntries(META.map((k) => [k, d[k]]));
    const flat = strip(frames.map((c) => flatten(c, d.layers, d.w, d.h)), d.w, d.h);
    await add(`sprites/${d.key}.png`, toB64(await encode(flat, d.w * frames.length, d.h)));
    await add(`sources/${d.key}.png`, toB64(await encode(sheet(frames, d.w, d.h), d.w * frames.length, d.h * d.layers.length)));
    const sha = await add(`sources/${d.key}.json`, pretty(meta));
    after.push(() => db.markSynced(d.key, d.rev, sha));
    counts.up++;
  }, 3);
  for (const key of deleted) if (remote.has(`sources/${key}.json`) && !local.has(key)) counts.gone++;
  for (const key of deleted) for (const p of [`sprites/${key}.png`, `sources/${key}.png`, `sources/${key}.json`])
    if (remote.has(p) && !local.has(key)) tree.push({ path: p, mode: "100644", type: "blob", sha: null });

  if (tree.length) {
    say("Saving to GitHub…");
    const t = await api("git/trees", { base_tree: base, tree });
    const c = await api("git/commits", { message: `Pixel Desk: ${counts.up} sent, ${counts.gone} deleted`, tree: t.sha, parents: [head] });
    try { await api("git/refs/heads/main", { sha: c.sha, force: false }, "PATCH"); }
    catch (e) {
      // Someone else saved in between: start over from their version.
      if (e.status === 422 && tries > 1) return sync({ repo, token }, choose, say, tries - 1);
      throw e;
    }
  }
  for (const f of after) await f();
  const left = (await db.get("kv", "deleted") || []).filter((k) => !deleted.has(k));
  await db.put("kv", "deleted", left);
  await db.put("kv", "lastSync", Date.now());
  return counts;
}
