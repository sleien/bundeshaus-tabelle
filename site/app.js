const $ = (id) => document.getElementById(id);
const num = new Intl.NumberFormat("de-CH");
const date = (d) => d.split("-").reverse().map(Number).join(".");
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const monthName = (m) => `${MONTHS[m.slice(5) - 1]} ${m.slice(0, 4)}`;
const PARTY_COLOR = { SVP: "#2e8b57", SP: "#d8232a", Mitte: "#f08a00", FDP: "#1d63b8", Grüne: "#7fb51b", GLP: "#16a7a0" };
const COUNCIL = { NR: "Nationalrat", SR: "Ständerat" };
const RESULT = { open: "Hängig", passed: "Angenommen", fulfilled: "Angenommen und abgeschlossen", failed: "Nicht durchgekommen", closed: "Erledigt" };
const KIND = { mandate: "Mandat oder Geldgeber", promise: "Versprechen", result: "Resultat" };

// Builds DOM nodes; strings always become text, so data can never inject markup.
function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "style") for (const [p, x] of Object.entries(v)) n.style.setProperty(p, x);
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  n.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return n;
}

const minutes = (s) => (s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${String(Math.round(s % 3600 / 60) % 60).padStart(2, "0")}`);
const COLUMNS = [
  { key: "name", label: "Name", text: true },
  { key: "paid", label: "Bezahlte Mandate" },
  { key: "filed", label: "Eingereicht" },
  { key: "passed", label: "Angenommen" },
  { key: "presence", label: "Teilnahme", format: (v) => `${(v * 100).toFixed(1)} %`, max: 1 },
  { key: "speeches", label: "Reden" },
  { key: "seconds", label: "Redezeit", format: minutes },
];

let data, research, view = [];
const state = { q: "", period: "all", council: "", party: "", canton: "", sort: "passed", dir: "desc", person: "" };

function inPeriod() {
  if (state.period === "all") return () => true;
  if (state.period === "year") {
    const d = new Date(data.generated);
    const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 11, 1)).toISOString().slice(0, 7);
    return (m) => m >= from;
  }
  return (m) => m === state.period;
}

function totals(p, keep) {
  const t = { voted: 0, missed: 0, excused: 0, filed: 0, passed: 0, questions: 0, speeches: 0, seconds: 0 };
  for (const [m, v] of Object.entries(p.months)) if (keep(m)) for (const k in t) t[k] += v[k];
  // No rate for people who were officially excused from more than half of the votes.
  const due = t.voted + t.missed;
  t.presence = due && due >= t.excused ? t.voted / due : null;
  t.paid = p.ties.filter((x) => x.paid).length;
  t.name = `${p.last} ${p.first}`;
  return t;
}

const plain = (s) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

function compute() {
  const keep = inPeriod(), q = plain(state.q.trim());
  view = data.people.filter((p) =>
    (!state.council || p.council === state.council) && (!state.party || p.party === state.party) &&
    (!state.canton || p.canton === state.canton) && (!q || p.search.includes(q)))
    .map((p) => ({ p, t: totals(p, keep) }));
  const { sort, dir } = state, s = dir === "asc" ? 1 : -1;
  view.sort((a, b) => {
    const x = a.t[sort], y = b.t[sort];
    if (x === null || y === null) return (x === null) - (y === null) || a.t.name.localeCompare(b.t.name, "de");
    return (sort === "name" ? s * x.localeCompare(y, "de") : s * (x - y)) || a.t.name.localeCompare(b.t.name, "de");
  });
  // Equal values share a rank.
  view.forEach((r, i) => { r.rank = r.t[sort] === null ? null : i && view[i - 1].t[sort] === r.t[sort] ? view[i - 1].rank : i + 1; });
}

const phone = matchMedia("(max-width: 640px)");
function render() {
  compute();
  // On phones the sorted column moves next to the name so it is always visible.
  const columns = phone.matches ? [COLUMNS[0], ...COLUMNS.slice(1).sort((a, b) => (b.key === state.sort) - (a.key === state.sort))] : COLUMNS;
  $("head").replaceChildren(el("th", { class: "rank", scope: "col" }, "Rang"), ...columns.map((c) =>
    el("th", { scope: "col", class: c.text ? "name" : "", "aria-sort": state.sort === c.key ? (state.dir === "asc" ? "ascending" : "descending") : null },
      el("button", { type: "button", "data-sort": c.key, onclick: () => sortBy(c) }, c.label, state.sort === c.key ? (state.dir === "asc" ? " ↑" : " ↓") : ""))));
  const max = Object.fromEntries(COLUMNS.filter((c) => !c.text).map((c) => [c.key, c.max ?? Math.max(1, ...view.map((r) => r.t[c.key] ?? 0))]));
  $("rows").replaceChildren(...view.map(({ p, t, rank }) => el("tr", { onclick: () => open(p.id) },
    el("td", { class: "rank" }, rank === null ? "–" : String(rank)),
    el("th", { scope: "row", class: "name" },
      el("button", { type: "button", "aria-haspopup": "dialog" }, `${p.first} ${p.last}`),
      el("span", { class: "meta" }, el("span", { class: "dot", style: { "--party": PARTY_COLOR[p.party] ?? "#8a94a3" } }), `${p.party}, ${p.canton}, ${COUNCIL[p.council]}`)),
    columns.slice(1).map((c) => t[c.key] === null
      ? el("td", { class: "none" }, p.council === "SR" ? "nicht erfasst" : t.excused ? "entschuldigt" : "–")
      : el("td", {}, c.format ? c.format(t[c.key]) : num.format(t[c.key]),
          el("span", { class: "meter", style: { "--w": `${100 * t[c.key] / max[c.key]}%` } }))))));
  if (!view.length) $("rows").append(el("tr", { class: "empty" }, el("td", { colspan: COLUMNS.length + 1 }, "Niemand entspricht diesen Filtern. Suche kürzen oder einen Filter zurücksetzen.")));
  $("count").textContent = `${view.length} von ${data.people.length} Ratsmitgliedern`;
  save();
}

function sortBy(c) {
  if (state.sort === c.key) state.dir = state.dir === "asc" ? "desc" : "asc";
  else { state.sort = c.key; state.dir = c.text ? "asc" : "desc"; }
  render();
  document.querySelector(`[data-sort="${c.key}"]`).focus();
}

// ---------- detail ----------
const NS = "http://www.w3.org/2000/svg";
function suit(ties) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 380 340"); svg.setAttribute("aria-hidden", "true");
  for (const [cls, d, fill] of [
    ["", "M145 14 190 120 235 14Z", "#f4f6fa"], ["", "M181 22h18l5 14-7 9 9 62-16 20-16-20 9-62-7-9Z", "#9c3018"],
    ["cloth", "M138 12 60 42Q34 52 27 82L4 340H376L353 82Q346 52 320 42L242 12 190 128Z"],
    ["lapel", "M138 12 116 24 108 66 128 72 120 84 190 170 190 128Z"], ["lapel", "M242 12 264 24 272 66 252 72 260 84 190 170 190 128Z"],
    ["lapel", "M188 170h4v170h-4ZM62 130h3l-8 210h-4ZM315 130h3l9 210h-4Z"],
  ]) { const e = document.createElementNS(NS, "path"); if (cls) e.setAttribute("class", cls); if (fill) e.setAttribute("fill", fill); e.setAttribute("d", d); svg.append(e); }
  const shown = ties.length > 10 ? ties.slice(0, 9) : ties;
  return el("div", { class: "suit", "aria-hidden": "true" }, svg, el("div", { class: "patches" },
    shown.map((t) => el("span", {}, el("i", {}, t.name.replace(/,[^,]*$/, "")))), ties.length > 10 && el("span", {}, el("i", {}, `+ ${ties.length - 9} weitere`))));
}

function long(items, build, n, label) {
  const list = (x) => el("ul", { class: "list" }, x.map(build));
  return items.length <= n + 3 ? [list(items)] : [list(items.slice(0, n)), el("details", {}, el("summary", {}, `${items.length - n} weitere ${label}`), list(items.slice(n)))];
}

function detail(p) {
  const paid = p.ties.filter((t) => t.paid), unpaid = p.ties.filter((t) => !t.paid);
  const tie = (t) => el("li", {}, el("b", {}, t.name), el("small", {}, [t.role, t.type].filter((x) => x && x !== "Keine Angaben").join(", ")));
  const count = (...r) => p.motions.filter((m) => r.includes(m.result)).length;
  const found = research[p.id];
  const sessions = data.sessions.map((s) => ({ s, t: totals(p, (m) => m >= s.start.slice(0, 7) && m <= s.end.slice(0, 7)) }))
    .filter(({ t }) => t.voted + t.missed + t.excused + t.speeches + t.filed + t.passed).reverse();
  const website = `https://www.parlament.ch/de/biografie?CouncillorId=${p.id}`;
  return [
    el("div", { class: "d-head" }, el("div", {}, el("h2", { id: "d-name" }, `${p.first} ${p.last}`),
      el("p", {}, `${p.partyName === "-" ? "Parteilos" : p.partyName}, ${p.cantonName}, ${COUNCIL[p.council]} seit ${date(p.since)}`),
      p.leaving && el("p", {}, `Tritt per ${date(p.leaving)} zurück`)),
      el("button", { type: "button", onclick: () => $("detail").close() }, "Schliessen")),
    el("div", { class: "d-body" },
      el("section", {}, el("h3", {}, paid.length === 1 ? "1 bezahltes Mandat" : `${paid.length} bezahlte Mandate`),
        paid.length ? [suit(paid), ...long(paid, tie, 5, "bezahlte Mandate")] : el("p", {}, "Keine bezahlten Mandate deklariert."),
        unpaid.length > 0 && el("details", {}, el("summary", {}, `${unpaid.length} unbezahlte Mandate`), el("ul", { class: "list" }, unpaid.map(tie)))),
      el("section", {}, el("h3", {}, "Vorstösse in dieser Legislatur"),
        p.motions.length ? [el("p", {}, `${p.motions.length} eingereicht: ${count("passed", "fulfilled")} angenommen, ${count("failed")} nicht durchgekommen, ${count("open")} hängig${count("closed") ? `, ${count("closed")} parlamentarische Initiativen erledigt` : ""}.`),
          el("p", { class: "note" }, "Nicht durchgekommen heisst abgelehnt, zurückgezogen oder nach zwei Jahren unbehandelt abgeschrieben."),
          ...long([...p.motions].sort((a, b) => !!b.passedOn - !!a.passedOn), (m) => el("li", {},
            el("a", { href: `https://www.parlament.ch/de/ratsbetrieb/suche-curia-vista/geschaeft?AffairId=${m.id}`, target: "_blank", rel: "noopener" }, m.title),
            el("small", {}, el("b", { class: m.result }, RESULT[m.result]), ` · ${m.type} ${m.nr}, ${date(m.filedOn)}${m.result === "open" ? `, ${m.status}` : ""}`)), 6, "Vorstösse")]
          : el("p", {}, "Keine Motion, kein Postulat und keine parlamentarische Initiative eingereicht.")),
      el("section", {}, el("h3", {}, "Session für Session"), sessions.length ? el("div", { class: "narrow" }, el("table", { class: "sessions" },
        el("thead", {}, el("tr", {}, ["Session", "Teilnahme", "Verpasst", "Entschuldigt", "Reden", "Angenommen"].map((h) => el("th", { scope: "col" }, h)))),
        el("tbody", {}, sessions.map(({ s, t }) => el("tr", {}, el("td", {}, s.name),
          el("td", {}, t.presence === null ? "–" : `${(t.presence * 100).toFixed(1)} %`), ...["missed", "excused"].map((k) => el("td", {}, p.council === "SR" ? "–" : num.format(t[k]))),
          el("td", {}, num.format(t.speeches)), el("td", {}, num.format(t.passed))))))) : el("p", {}, "Noch keine Session absolviert.")),
      el("section", {}, el("h3", {}, "KI-Recherche"), found?.findings.length ? [
        el("p", { class: "note" }, `Von einer KI im Web gefunden am ${date(found.updated)}. Bitte die Quelle prüfen.`),
        el("ul", { class: "list" }, found.findings.map((f) => el("li", {}, el("b", {}, f.title), el("div", {}, f.detail),
          el("small", {}, `${KIND[f.kind] ?? ""}${f.date ? `, ${date(f.date)}` : ""}, Quelle: `, /^https:\/\//.test(f.source_url) ? el("a", { href: f.source_url, target: "_blank", rel: "noopener nofollow" }, f.source_name) : f.source_name))))]
        : el("p", {}, found ? `Am ${date(found.updated)} gesucht, nichts Belegbares gefunden.` : "Für diese Person noch nicht durchgeführt.")),
      p.committees.length > 0 && el("section", {}, el("h3", {}, "Kommissionen"), el("ul", { class: "list" }, p.committees.map((c) => el("li", {}, c.name, el("small", {}, c.role))))),
      el("p", {}, el("a", { href: website, target: "_blank", rel: "noopener" }, "Profil auf parlament.ch"))),
  ];
}

function open(id) {
  const p = data.people.find((x) => x.id === Number(id));
  if (!p) return;
  state.person = String(p.id); save();
  $("detail").replaceChildren(...detail(p).filter(Boolean));
  if (!$("detail").open) $("detail").showModal();
  $("detail").scrollTop = 0;
}

// ---------- state, export, start ----------
const DEFAULTS = { ...state };
function save() {
  const q = new URLSearchParams(Object.entries(state).filter(([k, v]) => v !== DEFAULTS[k]));
  history.replaceState(null, "", q.size ? `#${q}` : location.pathname + location.search);
}
function restore() {
  const q = new URLSearchParams(location.hash.slice(1));
  for (const k in DEFAULTS) state[k] = q.get(k) ?? DEFAULTS[k];
  if (!COLUMNS.some((c) => c.key === state.sort)) state.sort = DEFAULTS.sort;
  for (const k of ["q", "period", "council", "party", "canton"]) { $(k).value = state[k]; if ($(k).value !== state[k]) { state[k] = DEFAULTS[k]; $(k).value = state[k]; } }
}

function csv() {
  const cell = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const lines = [["Rang", "Vorname", "Name", "Partei", "Kanton", "Rat", "Bezahlte Mandate", "Eingereicht", "Angenommen", "Teilnahme %", "Verpasste Abstimmungen", "Entschuldigte Abstimmungen", "Reden", "Redezeit (min)"],
    ...view.map(({ p, t, rank }) => [rank, p.first, p.last, p.party, p.canton, COUNCIL[p.council], t.paid, t.filed, t.passed,
      t.presence === null ? "" : (t.presence * 100).toFixed(1), p.council === "SR" ? "" : t.missed, p.council === "SR" ? "" : t.excused, t.speeches, Math.round(t.seconds / 60)])];
  const url = URL.createObjectURL(new Blob(["\uFEFF" + lines.map((l) => l.map(cell).join(";")).join("\r\n")], { type: "text/csv" }));
  el("a", { href: url, download: `bundeshaus-tabelle-${data.generated.slice(0, 10)}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function start() {
  const load = async (f) => { const r = await fetch(`data/${f}`, { cache: "no-cache" }); if (!r.ok) throw new Error(`${f}: ${r.status}`); return r.json(); };
  [data, research] = await Promise.all([load("politicians.json"), load("research.json").catch(() => ({}))]);
  for (const p of data.people) p.search = plain([p.first, p.last, p.first, p.party, p.cantonName, ...p.ties.map((t) => t.name)].join(" "));
  const active = [...new Set(data.people.flatMap((p) => Object.entries(p.months).filter(([, m]) => m.voted || m.speeches).map(([k]) => k)))].sort().reverse();
  $("period").append(el("option", { value: "all" }, `Legislatur seit ${monthName(data.legislature.start.slice(0, 7))}`), el("option", { value: "year" }, "Letzte 12 Monate"),
    el("optgroup", { label: "Monate mit Ratsbetrieb" }, active.map((m) => el("option", { value: m }, monthName(m)))));
  const options = (key, label) => [...new Map(data.people.map((p) => [p[key], label(p)]))].sort((a, b) => a[1].localeCompare(b[1], "de")).map(([v, l]) => el("option", { value: v }, l));
  $("party").append(...options("party", (p) => p.party));
  $("canton").append(...options("canton", (p) => p.cantonName));
  $("stand").textContent = `Stand ${date(data.generated.slice(0, 10))}.`;
  $("filters").addEventListener("submit", (e) => e.preventDefault());
  $("filters").addEventListener("input", (e) => { state[e.target.id] = e.target.value; render(); });
  $("csv").addEventListener("click", csv);
  $("detail").addEventListener("close", () => { state.person = ""; save(); });
  $("detail").addEventListener("click", (e) => { if (e.target === $("detail")) $("detail").close(); });
  const apply = () => { restore(); const person = state.person; render(); if (person) open(person); else if ($("detail").open) $("detail").close(); };
  addEventListener("hashchange", apply);
  phone.addEventListener("change", render);
  apply();
}
start().catch((err) => { console.error(err); $("count").textContent = "Die Daten konnten nicht geladen werden. Bitte Seite neu laden."; });
