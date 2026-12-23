// Rules every AI finding has to meet. Used by research.mjs before saving and by
// check.mjs before publishing.
export const KINDS = ["mandate", "promise", "result"];

export function problemsWith(f) {
  const out = [];
  if (!KINDS.includes(f?.kind)) out.push(`unknown kind ${f?.kind}`);
  for (const k of ["title", "detail", "source_name", "source_url"]) {
    if (typeof f?.[k] !== "string" || !f[k].trim()) out.push(`${k} missing`);
  }
  if (f?.title?.length > 140) out.push("title too long");
  if (f?.detail?.length > 500) out.push("detail too long");
  if (f?.source_url && !/^https:\/\/[^\s"'<>]+$/.test(f.source_url)) out.push("source_url is not an https address");
  if (f?.date !== null && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(f?.date ?? "")) out.push("date must be null, YYYY, YYYY-MM or YYYY-MM-DD");
  return out;
}
