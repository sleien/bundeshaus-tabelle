// Fails if the published data is broken. Runs before every deploy.
import { readFile } from "node:fs/promises";
import { problemsWith } from "./schema.mjs";

const load = async (f) => JSON.parse(await readFile(new URL(`../site/data/${f}`, import.meta.url), "utf8"));
const data = await load("politicians.json");
const research = await load("research.json");
const campaigns = await load("campaigns.json");
const errors = [];

if (data.people.length < 200 || data.people.length > 246) errors.push(`${data.people.length} members`);
const ids = new Set(data.people.map((p) => p.id));
if (ids.size !== data.people.length) errors.push("duplicate members");
for (const p of data.people) {
  if (!p.last || !p.party || !p.canton) errors.push(`${p.id}: name, party or canton missing`);
  for (const m of p.motions) if (m.vote && !(m.vote.yes + m.vote.no + m.vote.abstained <= 200 && m.vote.yes + m.vote.no > 0)) errors.push(`${p.id}: bad vote count for ${m.nr}`);
  for (const s of [...p.offices ?? [null], ...p.activities ?? [null]]) if (typeof s !== "string" || !s.trim()) errors.push(`${p.id}: bad office or activity`);
  for (const [month, m] of Object.entries(p.months)) {
    if (!/^\d{4}-\d{2}$/.test(month)) errors.push(`${p.id}: bad month ${month}`);
    if (Object.values(m).some((n) => !Number.isInteger(n) || n < 0)) errors.push(`${p.id}: bad number in ${month}`);
  }
}
if (data.people.filter((p) => p.offices?.length).length < 150) errors.push("too few members with offices");
for (const [id, r] of Object.entries(research)) {
  // Former members keep their entry; the page simply does not show it.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.updated ?? "")) errors.push(`research ${id}: updated missing`);
  for (const f of r.findings ?? [null]) for (const e of problemsWith(f)) errors.push(`research ${id}: ${e}`);
}
for (const [id, list] of Object.entries(campaigns)) for (const c of list) {
  if (!c.actor || !c.election || !(c.candidates >= 1)) errors.push(`campaign ${id}: incomplete`);
  if ([c.total, c.money, c.inKind, c.events, c.sales, c.own, ...c.gifts.map((g) => g.amount)].some((n) => !Number.isInteger(n) || n < 0)) errors.push(`campaign ${id}: bad amount`);
  if (c.gifts.some((g) => !g.from)) errors.push(`campaign ${id}: donor missing`);
  for (const u of [c.account, c.giftsFile]) if (u && !u.startsWith("https://politikfinanzierung.efk.admin.ch/")) errors.push(`campaign ${id}: bad link`);
}
if (Object.keys(campaigns).length < 150) errors.push("too few members with campaign data");
if (errors.length) { console.error(errors.slice(0, 30).join("\n")); process.exit(1); }
console.log(`OK: ${data.people.length} members, ${Object.keys(research).length} researched, ${Object.keys(campaigns).length} with campaign data, data from ${data.generated}`);
