// Automatic book hunt for the Books department (free: Open Library, no key).
// 1. For each topic in store/books.config.json, search Open Library and keep relevant, popular works.
// 2. Verify each one: a real ISBN-13 (checksum) whose edition record points back to the same work.
// 3. Score by popularity (reading logs, ratings, editions) and recency; keep the best `target` titles.
//    A title already in the shop leaves only if a newcomer beats it by `keep_margin` (no daily churn).
// 4. Download the cover into store/covers/ (edition cover, else work cover); no cover = text cover on the page.
// 5. Rewrite the books items of store/catalog.json. Run: node tools/books/hunt.mjs [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jpeg from 'jpeg-js';

// A scan of a blank or inner page is mostly white with almost no dark ink: not a front cover.
export function blankPage(buf) {
  try {
    const im = jpeg.decode(buf, { maxMemoryUsageInMB: 256 });
    let w = 0, dk = 0, n = 0;
    for (let i = 0; i < im.data.length; i += 16) { const L = im.data[i] * 0.3 + im.data[i + 1] * 0.59 + im.data[i + 2] * 0.11; n++; if (L > 225) w++; if (L < 110) dk++; }
    return w / n > 0.85 && dk / n < 0.022;
  } catch { return true; }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STORE = path.join(ROOT, 'store');
const CFG = JSON.parse(fs.readFileSync(path.join(STORE, 'books.config.json'), 'utf8'));
const CAT_PATH = path.join(STORE, 'catalog.json');
const DRY = process.argv.includes('--dry');
const UA = { 'User-Agent': 'MoniliVLR-store/1.0 (book catalogue; monili-vlr.github.io)' };
const normTitle = (d) => String(d.title).toLowerCase().replace(/modelling/g, 'modeling').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 5).join(' ') + '|' + String((d.author_name || [''])[0]).toLowerCase().split(/[ ,]/).filter(Boolean).pop();
const RESET = process.argv.includes('--reset');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, tries = 3) {
  for (let k = 0; k < tries; k++) {
    try { const r = await fetch(url, { headers: UA }); if (r.ok) return await r.json(); if (r.status === 404) return null; } catch {}
    await sleep(1500 * (k + 1));
  }
  return null;
}

export function isbn13ok(s) {
  if (!/^97[89]\d{10}$/.test(s)) return false;
  const d = [...s].map(Number);
  const sum = d.slice(0, 12).reduce((a, x, i) => a + x * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === d[12];
}

export function relevant(doc, topic, cfg = CFG) {
  // title + subjects, padded so ' ai ' style terms match at the edges
  const text = ' ' + [doc.title, doc.subtitle, ...(doc.subject || []).slice(0, 60)].join(' | ').toLowerCase() + ' ';
  if (cfg.blocked.some((b) => text.includes(b))) return false;
  if (topic.built !== false && !cfg.built.some((w) => text.includes(w))) return false;
  if (topic.also && !topic.also.some((w) => text.includes(w))) return false;
  return !topic.must || topic.must.some((w) => text.includes(w));
}

export function score(doc, now = new Date().getFullYear()) {
  const pop = (doc.readinglog_count || 0) + 3 * (doc.ratings_count || 0) + 2 * (doc.edition_count || 0) + (doc.want_to_read_count || 0);
  const age = now - (doc.first_publish_year || now - 30);
  const fresh = age <= 3 ? 1.5 : age <= 8 ? 1.2 : 1; // newer tools matter more in this field
  return Math.round(Math.log2(1 + pop) * fresh * 10) / 10;
}

async function verifyIsbn(doc) {
  const candidates = (doc.isbn || []).filter(isbn13ok).slice(0, 6);
  for (const isbn of candidates) {
    const ed = await getJson(`https://openlibrary.org/isbn/${isbn}.json`);
    await sleep(250);
    if (!ed || !(ed.works || []).some((w) => w.key === doc.key)) continue;
    const lang = (ed.languages || []).map((l) => l.key.split('/').pop());
    if (lang.length && !lang.some((l) => CFG.languages.includes(l))) continue;
    return { isbn, publisher: (ed.publishers || [])[0] || '', year: parseInt(String(ed.publish_date || '').match(/\d{4}/)?.[0] || doc.first_publish_year || '', 10) || null, cover: (ed.covers || []).find((c) => c > 0) || doc.cover_i || null };
  }
  return null;
}

async function saveCover(isbn, coverId) {
  const file = path.join(STORE, 'covers', isbn + '.jpg');
  if (fs.existsSync(file)) return `covers/${isbn}.jpg`;
  if (!coverId || DRY) return null;
  try {
    const r = await fetch(`https://covers.openlibrary.org/b/id/${coverId}-L.jpg`, { headers: UA });
    const buf = Buffer.from(await r.arrayBuffer());
    if (!r.ok || buf.length < 2000 || blankPage(buf)) return null; // tiny = placeholder; mostly white = inner page
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    return `covers/${isbn}.jpg`;
  } catch { return null; }
}

const FIELDS = 'key,title,subtitle,author_name,first_publish_year,isbn,cover_i,edition_count,ratings_count,readinglog_count,want_to_read_count,language,subject';

async function hunt() {
  const cat = JSON.parse(fs.readFileSync(CAT_PATH, 'utf8'));
  const current = cat.items.filter((i) => i.dept === 'books' && (!RESET || CFG.pinned.includes(i.isbn13)));
  const byWork = new Map(), titleSeen = new Map(current.map((i) => [normTitle({ title: i.title, author_name: [i.author] }), i.work]));
  for (const t of CFG.topics) {
    const j = await getJson(`https://openlibrary.org/search.json?${new URLSearchParams({ q: t.q, fields: FIELDS, limit: '40' })}`);
    await sleep(400);
    for (const d of j?.docs || []) {
      if (!d.key || !relevant(d, t)) continue;
      if (t.min_year && (d.first_publish_year || 0) < t.min_year) continue;
      const tk = normTitle(d);
      if (titleSeen.has(tk) && titleSeen.get(tk) !== d.key) continue;
      titleSeen.set(tk, d.key);
      if (d.language && !d.language.some((l) => CFG.languages.includes(l))) continue;
      const prev = byWork.get(d.key);
      if (prev) { prev.tags = [...new Set([...prev.tags, ...t.tags])]; prev.topics.push(t.q); continue; }
      byWork.set(d.key, { doc: d, tags: [...t.tags], topics: [t.q], score: score(d) });
    }
  }
  const ranked = [...byWork.values()].filter((x) => x.score >= CFG.min_score).sort((a, b) => b.score - a.score);
  console.log(`${byWork.size} relevant works, ${ranked.length} over the minimum score`);

  // keep pinned and current titles unless clearly beaten
  const keep = new Map(current.map((i) => [i.isbn13, i]));
  const chosen = [];
  for (const i of current) if (CFG.pinned.includes(i.isbn13)) chosen.push(i);
  const seenWorks = new Set(current.map((i) => i.work).filter(Boolean));
  const fresh = [], perTopic = {};
  for (const x of ranked) {
    if (fresh.length >= CFG.target * 2) break;
    if (seenWorks.has(x.doc.key)) { const old = current.find((i) => i.work === x.doc.key); old.score = x.score; old.tags = [...new Set([...old.tags, ...x.tags])]; continue; }
    const tq = x.topics[0], cap = CFG.topics.find((t) => t.q === tq)?.max || CFG.max_per_topic || 99;
    if ((perTopic[tq] || 0) >= cap) continue;
    const v = await verifyIsbn(x.doc);
    if (!v || keep.has(v.isbn)) continue;
    fresh.push({ x, v });
    perTopic[tq] = (perTopic[tq] || 0) + 1;
  }
  // Final choice, topic by topic in turns, so no topic floods the shelf. Inside a topic a title already
  // on the shelf keeps its place unless a newcomer beats it by keep_margin.
  const others = current.filter((i) => !CFG.pinned.includes(i.isbn13));
  const groups = new Map(CFG.topics.map((t) => [t.q, []]));
  const put = (q, e) => (groups.get(q) || groups.set(q, []).get(q)).push(e);
  for (const i of others) put(i.topic || CFG.topics[0].q, { item: i, s: (i.score || 0) * CFG.keep_margin });
  for (const f of fresh) put(f.x.topics[0], { f, s: f.x.score });
  for (const g of groups.values()) g.sort((a, b) => b.s - a.s);
  const make = ({ x, v }) => ({
    id: 'isbn-' + v.isbn, dept: 'books', title: [x.doc.title, x.doc.subtitle].filter(Boolean).join(': '),
    sub: (x.doc.author_name || []).slice(0, 2).join(', '), author: (x.doc.author_name || []).slice(0, 2).join(', '),
    publisher: v.publisher, year: v.year, isbn13: v.isbn, work: x.doc.key, topic: x.topics[0], score: x.score, auto: true,
    why: 'Among the most read books on ' + x.topics[0] + '.',
    source: 'https://openlibrary.org' + x.doc.key, url: 'books.html#isbn-' + v.isbn, tags: x.tags.slice(0, 5), coverId: v.cover,
  });
  for (let round = 0; chosen.length < CFG.target; round++) {
    let took = false;
    for (const [q, g] of groups) {
      const cap = CFG.topics.find((t) => t.q === q)?.max || CFG.max_per_topic || 99;
      if (round >= cap || !g[round] || chosen.length >= CFG.target) continue;
      chosen.push(g[round].item || make(g[round].f)); took = true;
    }
    if (!took) break;
  }
  for (const b of chosen) {
    // recheck kept covers too (hand-picked ones are trusted)
    const f = path.join(STORE, 'covers', b.isbn13 + '.jpg');
    if (!CFG.pinned.includes(b.isbn13) && fs.existsSync(f) && blankPage(fs.readFileSync(f))) { if (!DRY) fs.unlinkSync(f); delete b.cover; }
    const c = await saveCover(b.isbn13, b.coverId);
    if (c) b.cover = c;
    delete b.coverId;
  }
  // covers of books no longer in the shop are deleted
  const used = new Set(chosen.map((b) => b.isbn13 + '.jpg'));
  if (!DRY) for (const f of fs.readdirSync(path.join(STORE, 'covers'))) if (!used.has(f)) fs.unlinkSync(path.join(STORE, 'covers', f));
  const added = chosen.filter((b) => !keep.has(b.isbn13)).length, removed = current.filter((i) => !chosen.includes(i)).length;
  cat.items = cat.items.filter((i) => i.dept !== 'books').concat(chosen);
  cat.vocabulary = [...new Set([...cat.vocabulary, ...CFG.topics.flatMap((t) => t.tags)])];
  if (!DRY) fs.writeFileSync(CAT_PATH, JSON.stringify(cat, null, 2) + '\n');
  console.log(`books: ${chosen.length} (added ${added}, removed ${removed}, with cover ${chosen.filter((b) => b.cover).length})`);
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('hunt.mjs')) hunt().catch((e) => { console.error(e); process.exit(1); });
