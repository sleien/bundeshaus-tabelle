// Pulls declared campaign accounts from the register of the Swiss Federal Audit
// Office (EFK) and writes site/data/campaigns.json. No API key, no dependencies.
// Only final accounts are used, budgets are ignored.
import { readFile, writeFile, rename } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

const HOST = "https://politikfinanzierung.efk.admin.ch";
const DATA = new URL("../site/data/", import.meta.url);
const CONCURRENCY = 4; // be polite to a public service

async function get(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(HOST + path, { headers: { "User-Agent": "bundeshaus-tabelle/1.0" }, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (attempt === 4) throw new Error(`${err.message} for ${path}`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

async function pool(items, worker) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < items.length) { const i = next++; results[i] = await worker(items[i]); }
  }));
  return results;
}

// ---------- minimal xlsx reader ----------
function unzip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file");
  const files = {};
  for (let i = 0, at = buf.readUInt32LE(end + 16); i < buf.readUInt16LE(end + 10); i++) {
    const [method, size] = [buf.readUInt16LE(at + 10), buf.readUInt32LE(at + 20)];
    const [name, extra, comment, local] = [buf.readUInt16LE(at + 28), buf.readUInt16LE(at + 30), buf.readUInt16LE(at + 32), buf.readUInt32LE(at + 42)];
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(from, from + size);
    files[buf.toString("utf8", at + 46, at + 46 + name)] = () => (method ? inflateRawSync(raw) : raw).toString("utf8");
    at += 46 + name + extra + comment;
  }
  return files;
}

const unescape = (s) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (_, h, d, n) =>
  h || d ? String.fromCodePoint(parseInt(h ?? d, h ? 16 : 10)) : { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[n]);
const attr = (s, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(s)?.[1];

// Returns [{ name, rows }], each row an object keyed by its column heading.
function sheets(buf) {
  const files = unzip(buf);
  if (files["xl/sharedStrings.xml"]) throw new Error("shared strings are not supported");
  const rels = Object.fromEntries([...files["xl/_rels/workbook.xml.rels"]().matchAll(/<Relationship\b[^>]*>/g)]
    .map(([r]) => [attr(r, "Id"), attr(r, "Target").replace(/^\/?(xl\/)?/, "xl/")]));
  return [...files["xl/workbook.xml"]().matchAll(/<sheet\b[^>]*>/g)].map(([s]) => {
    const rows = [...files[rels[attr(s, "r:id")]]().matchAll(/<row\b[^>]*>(.*?)<\/row>/gs)].map(([, row]) => {
      const cells = {};
      for (const [, a, body] of row.matchAll(/<c\b([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)) {
        const text = [...(body ?? "").matchAll(/<(?:t|v)\b[^>]*>(.*?)<\/(?:t|v)>/gs)].map((m) => unescape(m[1])).join("");
        cells[/^[A-Z]+/.exec(attr(a, "r"))[0]] = text.trim();
      }
      return cells;
    });
    const head = rows[0] ?? {};
    return { name: unescape(attr(s, "name")), rows: rows.slice(1).map((r) => Object.fromEntries(Object.entries(head).map(([c, h]) => [h, r[c] ?? ""]))) };
  });
}

// ---------- values ----------
const plain = (s) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z]+/g, " ").trim();
// Registers spell given names differently ("Matthias" or "Matthias Samuel"), so a
// match needs the full surname, the first given name and the canton.
const isSame = (p, c) => c.canton === plain(p.cantonName).replace("a rh", "ausserrhoden").replace("i rh", "innerrhoden") &&
  [...plain(p.last).split(" "), plain(p.first).split(" ")[0]].every((w) => c.words.includes(w));
function francs(v, where) {
  const n = Number(v);
  if (v === undefined || v === "" || !Number.isFinite(n) || n < 0) throw new Error(`Bad amount "${v}" in ${where}`);
  return Math.round(n);
}
// "Egger Mike (St. Gallen, Schweizerische Volkspartei), Schmid Sascha (...)"
// or, less often, "Simone de Montmollin, Cyril Aellen (Genf, FDP.Die Liberalen)".
function candidates(text) {
  // Drop nicknames and other brackets without a comma: "Niklaus (Nik) (Zürich, ...)".
  return [...text.replace(/\([^(),]*\)/g, " ").matchAll(/([^()]+)\(([^(),]+),[^()]*(?:\([^()]*\)[^()]*)*\)/g)].flatMap(([, names, canton]) =>
    names.split(/[,;]/).map((n) => n.trim()).filter(Boolean).map((name) => ({ words: plain(name).split(" "), canton: plain(canton) })));
}

// ---------- crawl ----------
const { people } = JSON.parse(await readFile(new URL("politicians.json", DATA), "utf8"));
const register = JSON.parse(await get("/api/frontend/v1/de/campaign_candidates?group_by=alphabetical")).data.tree_roots;

const campaigns = new Map();
for (const election of register) {
  (function walk(node) {
    if (node.type === "campaign") {
      const c = campaigns.get(node.id) ?? { id: node.id, actor: node.label.split("Akteur/in: ").pop().replace(/, [^,]*$/, "") };
      for (const f of node.children ?? []) {
        if (/Schlussrechnung über die Einnahmen/.test(f.label)) c.account = f.download_path;
        if (/Zuwendungen über 15 000 Franken \((Schlussrechnung|inkl)/.test(f.label)) c.gifts = f.download_path;
      }
      campaigns.set(node.id, c);
    }
    for (const child of node.children ?? []) walk(child);
  })(election);
}
const final = [...campaigns.values()].filter((c) => c.account);
if (final.length < 200) throw new Error(`Only ${final.length} final accounts, refusing to write`);

const out = {};
await pool(final, async (c) => {
  const row = sheets(await get(c.account))[0].rows[0];
  const names = candidates(row["Kampagne"]);
  const where = `campaign ${c.id}`;
  const members = people.filter((p) => {
    const hits = names.filter((n) => isSame(p, n)).length;
    if (hits > 1) throw new Error(`${p.first} ${p.last} matches ${hits} candidates in ${where}`);
    return hits;
  });
  if (!members.length) return;
  const gifts = !c.gifts ? [] : sheets(await get(c.gifts)).flatMap(({ name, rows }) => rows.filter((r) => r["Wert (in CHF)"]).map((r) => {
    const person = name.startsWith("Natürliche"), anonymous = name.startsWith("Anonym");
    return {
      from: anonymous ? "Anonym" : person ? "Privatperson" : r["Firma des Urhebers der Zuwendung"],
      self: person && names.length === 1 && isSame(members[0], { canton: names[0].canton, words: plain(`${r["Vorname des Urhebers der Zuwendung"]} ${r["Name des Urhebers der Zuwendung"]}`).split(" ") }),
      place: r[person ? "Wohnsitzgemeinde" : "Gemeinde des Geschäftssitzes"] ?? "",
      what: r["Beschreibung der Leistung"] || r["Art der Leistung"] || "",
      amount: francs(r["Wert (in CHF)"], where),
    };
  })).sort((a, b) => b.amount - a.amount);
  const amount = (h) => francs(row[`${h} (in CHF)`], where);
  const entry = {
    election: row["Kampagnenfinanzierung"], actor: c.actor, candidates: names.length,
    total: amount("Gesamtbetrag der Einnahmen"), money: amount("Einnahmen durch monetäre Zuwendungen"),
    inKind: amount("Wert der Einnahmen durch nichtmonetäre Zuwendungen"), events: amount("Einnahmen durch Veranstaltungen"),
    sales: amount("Einnahmen durch den Verkauf von Gütern und Dienstleistungen"), own: amount("Monetäre Eigenmittel"),
    gifts, account: HOST + c.account, giftsFile: c.gifts ? HOST + c.gifts : null,
  };
  for (const p of members) (out[p.id] ??= []).push(entry);
});
for (const list of Object.values(out)) list.sort((a, b) => a.candidates - b.candidates || b.total - a.total);

const file = new URL("campaigns.json", DATA), tmp = new URL("campaigns.json.tmp", DATA);
const previous = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
if (previous && Object.keys(out).length < Object.keys(previous).length * 0.8) throw new Error("Far fewer matches than before, refusing to write");
await writeFile(tmp, JSON.stringify(out));
await rename(tmp, file);
console.log(`${final.length} final accounts, ${Object.keys(out).length} members matched`);
