// Pulls every active member of the National Council and Council of States from
// the official open data service of the Swiss Parliament and writes
// site/data/politicians.json. No API key, no dependencies.
import { readFile, writeFile, rename } from "node:fs/promises";

const BASE = "https://ws.parlament.ch/odata.svc/";
const OUT = new URL("../site/data/politicians.json", import.meta.url);
const PAGE = 1000;
const CONCURRENCY = 4; // be polite to a public service

// ---------- OData helpers ----------
// The firewall answers /$count with "Request Rejected" when JSON is requested.
async function request(url, parse, accept = "application/json") {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: accept, "User-Agent": "bundeshaus-tabelle/1.0" },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { fatal: res.status === 400 || res.status === 404 });
      return parse(await res.text());
    } catch (err) {
      if (err.fatal || attempt === 4) throw new Error(`${err.message} for ${url}`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

function urlFor(entity, params) {
  const q = Object.entries(params).map(([k, v]) => `$${k}=${encodeURIComponent(v)}`);
  return `${BASE}${entity}?${q.join("&")}`;
}

// Fetches all rows and proves completeness against the server's own count.
async function all(entity, filter, select) {
  const where = `Language eq 'DE'${filter ? ` and ${filter}` : ""}`;
  const expected = await request(urlFor(`${entity}/$count`, { filter: where }), (t) => {
      const n = t.replace(/^\uFEFF/, "").trim();
      if (!/^\d+$/.test(n)) throw new Error("count is not a number");
      return Number(n);
    }, "*/*");
  const rows = [];
  while (rows.length < expected) {
    const page = await request(
      urlFor(entity, { filter: where, select, orderby: "ID", top: PAGE, skip: rows.length }),
      (t) => { const d = JSON.parse(t).d; return Array.isArray(d) ? d : d.results; });
    if (!page.length) break;
    rows.push(...page);
  }
  if (rows.length !== expected) {
    throw new Error(`${entity}: got ${rows.length} rows, server reports ${expected}`);
  }
  return rows;
}

async function pool(items, worker) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < items.length) { const i = next++; results[i] = await worker(items[i]); }
  }));
  return results;
}

// ---------- value helpers ----------
const ms = (d) => (d ? Number(/-?\d+/.exec(d)[0]) : null);
const day = (d) => (d ? new Date(ms(d)).toISOString().slice(0, 10) : null);
const groupBy = (rows, key) => {
  const m = new Map();
  for (const r of rows) (m.get(r[key]) ?? m.set(r[key], []).get(r[key])).push(r);
  return m;
};

// Offices and activities are one text field per member, separated by semicolons.
const entries = (text) => [...new Set((text ?? "").split(/[;\n]/).map((s) => s.trim())
  .filter((s) => /\p{L}/u.test(s) && !/^(autres?|andere|altro|keine|aucune?|nessuno)$/i.test(s)))];

// BusinessStatusId values. 209 means parliament passed the motion or postulate
// and handed it to the Federal Council; 215/216/218 only occur after that.
const HANDED_OVER = 209, DONE = 229;
const AFTER_HANDOVER = new Set([209, 215, 216, 218]);
const REPORT_DELIVERED = 218; // 216 is only a request to close, councils can refuse it

function outcomeOf(history) {
  const h = [...history].sort((a, b) => ms(a.BusinessStatusDate) - ms(b.BusinessStatusDate));
  const passed = h.find((s) => s.BusinessStatusId === HANDED_OVER) ??
    h.find((s) => AFTER_HANDOVER.has(s.BusinessStatusId));
  const closed = h.find((s) => s.BusinessStatusId === DONE);
  if (passed) {
    const fulfilled = closed ?? h.find((s) => s.BusinessStatusId === REPORT_DELIVERED);
    return { result: fulfilled ? "fulfilled" : "passed", passedOn: day(passed.BusinessStatusDate) };
  }
  return { result: closed ? "failed" : "open", passedOn: null };
}

const PARTY = { "M-E": "Mitte", "FDP-Liberale": "FDP", GRÜNE: "Grüne", glp: "GLP", Al: "AL", "-": "parteilos" };

// The service starts a new membership record every term and on every change of
// party, so walk back through records that follow on without a gap.
function memberSince(m, records) {
  let since = ms(m.DateJoining);
  const own = records.filter((r) => r.CouncilAbbreviation === m.CouncilAbbreviation)
    .sort((a, b) => ms(b.DateJoining) - ms(a.DateJoining));
  for (const r of own) {
    if (ms(r.DateJoining) < since && (ms(r.DateLeaving) ?? Infinity) >= since - 14 * 864e5) since = ms(r.DateJoining);
  }
  return new Date(since).toISOString().slice(0, 10);
}

// Whether Yes meant supporting the item (1) or following a proposal to reject it
// (-1). Wordings come in German and French. Votes on single points, procedure or
// anything unclear return 0 and are not shown.
function direction(yes) {
  const s = (yes ?? "").toLowerCase();
  if (/ordre|ordnungsantrag|point|punkt|ziffer|renvo|rückweis|class|abschreib|suspen|sisti/.test(s)) return 0;
  if (/rejet|ablehn|ne pas donner suite|keine folge/.test(s)) return -1;
  return /annahme|annehm|ado(p|t)|adp|donner suite|folge geben/.test(s) ? 1 : 0;
}

// ---------- crawl ----------
async function main() {
  const t0 = Date.now();
  const log = (m) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s  ${m}`);

  const now = Date.now();
  const periods = await all("LegislativePeriod", "",
    "LegislativePeriodNumber,StartDate,EndDate");
  const period = periods.filter((p) => ms(p.StartDate) <= now)
    .sort((a, b) => ms(b.StartDate) - ms(a.StartDate))[0];
  const start = day(period.StartDate);
  const since = `datetime'${start}T00:00:00'`;

  const [membersRaw, tenures, interests, committees, sessions] = await Promise.all([
    all("MemberCouncil", "Active eq true",
      "PersonNumber,FirstName,LastName,CouncilAbbreviation,CantonAbbreviation,CantonName,PartyAbbreviation,PartyName,ParlGroupName,DateJoining,DateLeaving,Mandates,AdditionalActivity"),
    all("MemberCouncilHistory", "", "PersonNumber,CouncilAbbreviation,DateJoining,DateLeaving"),
    all("PersonInterest", "",
      "PersonNumber,InterestName,InterestTypeText,FunctionInAgencyText,Paid"),
    all("MemberCommittee", "",
      "PersonNumber,CommitteeName,Abbreviation,CommitteeFunctionName"),
    all("Session", `LegislativePeriodNumber eq ${period.LegislativePeriodNumber}`,
      "ID,SessionName,StartDate,EndDate"),
  ]);
  const members = membersRaw.filter((m) => ["NR", "SR"].includes(m.CouncilAbbreviation));
  const started = sessions.filter((s) => ms(s.StartDate) <= now);
  log(`${members.length} members, ${interests.length} interests, ${started.length} sessions`);

  // Motions often take years, so items filed before this term but passed during
  // it have to be fetched too. 2011 covers everything still open in 2023.
  const older = "(BusinessType eq 5 or BusinessType eq 6)";
  const before = (field) => `${older} and ${field} ge datetime'2011-01-01T00:00:00' and ${field} lt ${since}`;
  const [roles, businesses, statuses, olderRoles, olderBusinesses, olderPassed] = await Promise.all([
    all("BusinessRole", `Role eq 7 and MemberCouncilNumber ne null and BusinessSubmissionDate ge ${since}`,
      "BusinessNumber,MemberCouncilNumber"),
    all("Business", `SubmissionDate ge ${since}`,
      "ID,BusinessShortNumber,BusinessTypeName,Title,SubmissionDate,BusinessStatusText"),
    all("BusinessStatus", `BusinessNumber ge ${start.slice(0, 4)}0000`,
      "BusinessNumber,BusinessStatusId,BusinessStatusDate"),
    all("BusinessRole", `Role eq 7 and MemberCouncilNumber ne null and ${before("BusinessSubmissionDate")}`,
      "BusinessNumber,MemberCouncilNumber"),
    all("Business", before("SubmissionDate"),
      "ID,BusinessShortNumber,BusinessTypeName,Title,SubmissionDate,BusinessStatusText"),
    // Every hand-over and everything after it, to find the first one per item.
    all("BusinessStatus", `BusinessNumber ge 20110000 and BusinessNumber lt ${start.slice(0, 4)}0000 and (BusinessStatusId eq 209 or BusinessStatusId eq 215 or BusinessStatusId eq 216 or BusinessStatusId eq 218 or BusinessStatusId eq 229)`,
      "BusinessNumber,BusinessStatusId,BusinessStatusDate"),
  ]);
  log(`${businesses.length} items of business, ${statuses.length} status changes`);

  const speeches = (await pool(started, (s) =>
    all("Transcript", `IdSession eq '${s.ID}' and Type eq 1 and PersonNumber ne null`,
      "PersonNumber,Function,Start,End,MeetingDate"))).flat();
  log(`${speeches.length} speeches`);

  // The service only publishes roll-call votes for the National Council.
  const national = members.filter((m) => m.CouncilAbbreviation === "NR");
  // Members who left during the term are needed for correct vote counts.
  const gone = new Set(tenures.filter((r) => r.CouncilAbbreviation === "NR" && ms(r.DateLeaving) >= Date.parse(start)).map((r) => r.PersonNumber));
  const voters = [...new Set([...national.map((m) => m.PersonNumber), ...gone])];
  const ballots = await all("Vote", `IdLegislativePeriod eq ${period.LegislativePeriodNumber}`, "ID,BusinessNumber,MeaningYes,MeaningNo,VoteEnd");
  const votes = new Map(await pool(voters, async (id) => [id,
    await all("Voting", `PersonNumber eq ${id} and IdLegislativePeriod eq ${period.LegislativePeriodNumber}`,
      "IdVote,Decision,VoteEnd")]));
  log(`${[...votes.values()].reduce((n, v) => n + v.length, 0)} individual votes`);

  // ---------- assemble ----------
  const business = new Map(businesses.map((b) => [b.ID, b]));
  const history = groupBy(statuses, "BusinessNumber");
  for (const [number, rows] of groupBy(olderPassed, "BusinessNumber")) history.set(number, rows);
  const filedEarlier = new Set();
  for (const b of olderBusinesses) {
    const { passedOn } = outcomeOf(history.get(b.ID) ?? []);
    if (passedOn && passedOn >= start) { business.set(b.ID, b); filedEarlier.add(b.ID); }
  }
  log(`${filedEarlier.size} older items passed this term`);
  const byPerson = {
    tenures: groupBy(tenures, "PersonNumber"),
    interests: groupBy(interests, "PersonNumber"),
    committees: groupBy(committees, "PersonNumber"),
    roles: groupBy([...roles, ...olderRoles.filter((r) => filedEarlier.has(r.BusinessNumber))], "MemberCouncilNumber"),
    speeches: groupBy(speeches, "PersonNumber"),
  };
  const unknownDecisions = new Set();

  const tally = new Map();
  for (const rows of votes.values()) for (const v of rows) {
    const t = tally.get(v.IdVote) ?? tally.set(v.IdVote, [0, 0, 0, 0]).get(v.IdVote);
    t[v.Decision <= 3 ? v.Decision - 1 : 3]++; // yes, no, abstained, everything else
  }
  // An item gets a count only if the council took exactly one clear vote on it.
  const councilVote = new Map();
  for (const [number, list] of groupBy(ballots, "BusinessNumber")) {
    const sign = direction(list[0].MeaningYes), t = tally.get(list[0].ID);
    if (list.length !== 1 || !sign || !t) continue;
    // Some records label both options the same, or both options adopt a version.
    if (direction(list[0].MeaningNo) === sign) continue;
    if (t[0] + t[1] + t[2] + t[3] < 190 || t[0] + t[1] + t[2] + t[3] > 200) throw new Error(`Vote ${list[0].ID} has ${t} ballots`);
    councilVote.set(number, { yes: sign > 0 ? t[0] : t[1], no: sign > 0 ? t[1] : t[0], abstained: t[2], date: day(list[0].VoteEnd) });
  }
  log(`${ballots.length} votes, ${councilVote.size} with a clear single count`);

  const people = members.map((m) => {
    const id = m.PersonNumber;
    const months = {};
    // voted, missed, excused, motions etc. filed, passed, questions, speeches, seconds
    const bucket = (d) => (months[d.slice(0, 7)] ??=
      { voted: 0, missed: 0, excused: 0, filed: 0, passed: 0, questions: 0, speeches: 0, seconds: 0 });

    for (const v of votes.get(id) ?? []) {
      const b = bucket(day(v.VoteEnd));
      if (v.Decision <= 3) b.voted++;
      else if (v.Decision === 5) b.missed++;
      else if (v.Decision === 6) b.excused++;
      else if (v.Decision !== 7) unknownDecisions.add(v.Decision); // 7 = presiding, does not vote
    }

    for (const s of byPerson.speeches.get(id) ?? []) {
      // Chairing the council is not a speech.
      if (/^(P|1VP|2VP)-/.test(s.Function ?? "")) continue;
      const d = s.MeetingDate;
      const b = bucket(`${d.slice(0, 4)}-${d.slice(4, 6)}`);
      b.speeches++;
      const sec = (ms(s.End) - ms(s.Start)) / 1000;
      if (sec > 0 && sec < 7200) b.seconds += Math.round(sec);
    }

    const motions = [];
    for (const number of new Set((byPerson.roles.get(id) ?? []).map((r) => r.BusinessNumber))) {
      const b = business.get(number);
      if (!b) continue;
      const filedOn = day(b.SubmissionDate);
      if (!["Motion", "Postulat", "Parlamentarische Initiative"].includes(b.BusinessTypeName)) {
        bucket(filedOn).questions++;
        continue;
      }
      if (filedOn >= start) bucket(filedOn).filed++;
      const o = outcomeOf(history.get(number) ?? []);
      // Parliamentary initiatives never reach status 209, so "passed" is not
      // defined for them: show the official status text instead.
      if (b.BusinessTypeName === "Parlamentarische Initiative") {
        o.result = o.result === "open" ? "open" : "closed";
      }
      if (o.passedOn) bucket(o.passedOn).passed++;
      motions.push({ id: number, nr: b.BusinessShortNumber, type: b.BusinessTypeName,
        title: b.Title, filedOn, status: b.BusinessStatusText, ...o, vote: councilVote.get(number) });
    }
    motions.sort((a, b) => b.filedOn.localeCompare(a.filedOn) || b.id - a.id);

    return {
      id, first: m.FirstName, last: m.LastName, council: m.CouncilAbbreviation,
      canton: m.CantonAbbreviation, cantonName: m.CantonName,
      party: PARTY[m.PartyAbbreviation] ?? m.PartyAbbreviation,
      partyName: m.PartyName, group: m.ParlGroupName,
      since: memberSince(m, byPerson.tenures.get(id) ?? []), leaving: day(m.DateLeaving),
      committees: (byPerson.committees.get(id) ?? []).map((c) =>
        ({ name: c.CommitteeName, short: c.Abbreviation, role: c.CommitteeFunctionName })),
      ties: (byPerson.interests.get(id) ?? [])
        .map((i) => ({ name: i.InterestName, type: i.InterestTypeText, role: i.FunctionInAgencyText, paid: i.Paid === true }))
        .sort((a, b) => b.paid - a.paid || a.name.localeCompare(b.name, "de")),
      offices: entries(m.Mandates), activities: entries(m.AdditionalActivity),
      months, motions,
    };
  }).sort((a, b) => a.last.localeCompare(b.last, "de") || a.first.localeCompare(b.first, "de"));

  if (unknownDecisions.size) throw new Error(`Unknown vote decisions: ${[...unknownDecisions]}`);

  const data = {
    generated: new Date().toISOString(),
    source: "https://ws.parlament.ch/odata.svc",
    legislature: { number: period.LegislativePeriodNumber, start, end: day(period.EndDate) },
    sessions: started.map((s) => ({ id: s.ID, name: s.SessionName, start: day(s.StartDate), end: day(s.EndDate) }))
      .sort((a, b) => a.start.localeCompare(b.start)),
    people,
  };

  // Never replace good data with a crawl that looks broken.
  const previous = await readFile(OUT, "utf8").then(JSON.parse).catch(() => null);
  if (people.length < 200) throw new Error(`Only ${people.length} members, refusing to write`);
  if (previous && people.length < previous.people.length * 0.9) {
    throw new Error(`Members dropped from ${previous.people.length} to ${people.length}, refusing to write`);
  }
  const tmp = new URL("politicians.json.tmp", OUT);
  await writeFile(tmp, JSON.stringify(data));
  await rename(tmp, OUT);
  log(`wrote ${people.length} members`);
}

await main();
