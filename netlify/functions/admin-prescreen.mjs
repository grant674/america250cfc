// ============================================================
// America250 CFC — Admin: save staff pre-score and verification
// Admin-cookie gated. POST { id, admin_scores?, verification? }.
//
//   admin_scores: null                      → remove the staff override
//                 { dims: { community, feasibility, innovation,
//                           sustainability, founder_team }, note }
//                                           → staff's own scores, each 0-10
//                                             (half points allowed), all five
//   verification: { checks: { nonprofit, organization, eligibility, coi,
//                             content, duplicate }, notes,
//                   guidestar: platinum | gold | silver | bronze | no_seal | no_profile | null }
//                 each check 'ok' | 'issue' | null
//
// The staff override, when present, is the score the ranking uses
// (applications.prescore_total); otherwise Claude's suggestion is. The
// verification status is derived here: any 'issue' → issue, all six 'ok' →
// verified, some → in_progress, none → unverified.
// Every save is recorded in audit_log with before / after.
// Needs the 2026-12-02 pre-screening migration.
// ============================================================

import { createHmac, timingSafeEqual } from "node:crypto";

const SUPABASE_URL = "https://emhcsinxtxshdgiceofa.supabase.co";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const ALLOWED_ORIGIN = "https://america250cfc.org";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DIMS = [
  { key: "community", weight: 25 },
  { key: "feasibility", weight: 20 },
  { key: "innovation", weight: 20 },
  { key: "sustainability", weight: 20 },
  { key: "founder_team", weight: 15 },
];
const CHECK_KEYS = ["nonprofit", "organization", "eligibility", "coi", "content", "duplicate"];
const MAX_NOTE = 4000;
const GUIDESTAR_VALUES = ["platinum", "gold", "silver", "bronze", "no_seal", "no_profile"];
const COLS = "prescore_ai,prescore_admin,prescore_total,prescore_at,verification,verification_status,verified_at";

function constantTimeEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ab = Buffer.from(a, "utf8"), bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
function adminToken(password) {
  const secret = process.env.NN_AUTH_SECRET;
  if (!secret) throw new Error("NN_AUTH_SECRET not configured");
  return createHmac("sha256", secret).update("nn-admin-v1:" + password).digest("hex");
}
function cookieValues(header, name) {
  if (!header) return [];
  const re = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`, "g");
  const out = []; let m;
  while ((m = re.exec(header)) !== null) if (m[1]) out.push(m[1]);
  return out;
}
function anyEq(c, e) { let f = false; for (const x of c) if (constantTimeEq(x, e)) f = true; return f; }
const noStore = { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY" };
const reply = (statusCode, obj) => ({ statusCode, headers: noStore, body: JSON.stringify(obj) });
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function verificationStatus(checks) {
  const vals = CHECK_KEYS.map((k) => checks[k]);
  if (vals.some((v) => v === "issue")) return "issue";
  if (vals.every((v) => v === "ok")) return "verified";
  if (vals.some((v) => v === "ok")) return "in_progress";
  return "unverified";
}

export const handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, { error: "method_not_allowed" });
  if (!SUPABASE_SERVICE_ROLE_KEY || !ADMIN_PASSWORD) return reply(500, { error: "not_configured" });

  const cands = cookieValues(event.headers.cookie || event.headers.Cookie || "", "nn_admin");
  if (!anyEq(cands, adminToken(ADMIN_PASSWORD))) return reply(401, { error: "unauthorized" });
  const origin = event.headers.origin || event.headers.Origin || "";
  if (origin && origin !== ALLOWED_ORIGIN) return reply(403, { error: "forbidden_origin" });

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "bad_json" }); }
  if (!isObj(body)) return reply(400, { error: "bad_json" });
  const id = typeof body.id === "string" ? body.id.toLowerCase() : "";
  if (!UUID_RE.test(id)) return reply(400, { error: "invalid_id" });
  const hasScores = "admin_scores" in body;
  const hasVerification = "verification" in body;
  if (!hasScores && !hasVerification) return reply(400, { error: "nothing_to_save" });

  const now = new Date().toISOString();
  const patch = {};

  // ----- Staff scores: all five, or null to remove the override -----
  let adminScores; // undefined = untouched
  if (hasScores) {
    if (body.admin_scores === null) {
      adminScores = null;
    } else {
      if (!isObj(body.admin_scores) || !isObj(body.admin_scores.dims)) return reply(400, { error: "invalid_scores" });
      const dims = {};
      let sum = 0;
      for (const d of DIMS) {
        const v = body.admin_scores.dims[d.key];
        // 0-10 in half points.
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 10 || !Number.isInteger(v * 2)) {
          return reply(400, { error: "invalid_score", field: d.key });
        }
        dims[d.key] = v;
        sum += v * d.weight;
      }
      const note = typeof body.admin_scores.note === "string" ? body.admin_scores.note.trim() : "";
      if (note.length > MAX_NOTE) return reply(400, { error: "note_too_long" });
      adminScores = { dims, total: Math.round(sum * 10) / 100, note, updated_at: now };
    }
    patch.prescore_admin = adminScores;
  }

  // ----- Verification checklist -----
  if (hasVerification) {
    const v = body.verification;
    if (!isObj(v) || !isObj(v.checks)) return reply(400, { error: "invalid_verification" });
    const checks = {};
    for (const k of CHECK_KEYS) {
      const c = v.checks[k];
      if (c === "ok" || c === "issue") checks[k] = c;
      else if (c == null || c === "") checks[k] = null;
      else return reply(400, { error: "invalid_check", field: k });
    }
    const notes = typeof v.notes === "string" ? v.notes.trim() : "";
    if (notes.length > MAX_NOTE) return reply(400, { error: "note_too_long" });
    // What staff found on the organization's GuideStar (Candid) profile. A
    // record only: it does not count toward the verification status.
    const guidestar = v.guidestar == null || v.guidestar === "" ? null : v.guidestar;
    if (guidestar !== null && !GUIDESTAR_VALUES.includes(guidestar)) return reply(400, { error: "invalid_guidestar" });
    const status = verificationStatus(checks);
    patch.verification = { checks, notes, guidestar, updated_at: now };
    patch.verification_status = status;
    patch.verified_at = status === "verified" ? now : null;
  }

  const sb = { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` };
  const lookup = await fetch(`${SUPABASE_URL}/rest/v1/applications?id=eq.${id}&select=${COLS}`, { headers: sb });
  if (!lookup.ok) {
    const errText = await lookup.text();
    // 42703 = undefined column: the pre-screening migration has not been applied.
    if (/42703|does not exist/.test(errText)) return reply(409, { error: "migration_missing" });
    console.error("admin-prescreen lookup failed:", lookup.status, errText);
    return reply(502, { error: "lookup_failed" });
  }
  const before = (await lookup.json())[0];
  if (!before) return reply(404, { error: "not_found" });

  // The ranking score follows the staff override when there is one, and falls
  // back to Claude's total when the override is removed.
  if (hasScores) {
    const aiTotal = before.prescore_ai && typeof before.prescore_ai.total === "number" ? before.prescore_ai.total : null;
    patch.prescore_total = adminScores ? adminScores.total : aiTotal;
    patch.prescore_at = adminScores ? now : (aiTotal != null ? (before.prescore_ai.scored_at || before.prescore_at) : null);
  }
  // Keep the first verification time if it was already verified and still is.
  if (hasVerification && patch.verification_status === "verified" && before.verification_status === "verified" && before.verified_at) {
    patch.verified_at = before.verified_at;
  }

  const upRes = await fetch(`${SUPABASE_URL}/rest/v1/applications?id=eq.${id}&select=${COLS}`, {
    method: "PATCH",
    headers: { ...sb, "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify(patch),
  });
  if (!upRes.ok) {
    console.error("admin-prescreen save failed:", upRes.status, await upRes.text());
    return reply(502, { error: "save_failed" });
  }
  const savedRow = (await upRes.json())[0] || {};
  // Only the pre-screening columns go back to the page.
  const saved = Object.fromEntries(COLS.split(",").map((c) => [c, savedRow[c] ?? null]));

  const auditOf = (r) => r && {
    prescore_admin: r.prescore_admin, prescore_total: r.prescore_total,
    verification: r.verification, verification_status: r.verification_status,
  };
  await fetch(`${SUPABASE_URL}/rest/v1/audit_log`, {
    method: "POST",
    headers: { ...sb, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({
      actor: "admin",
      action: hasVerification && hasScores ? "prescreen_update" : hasVerification ? "verification_update" : "prescore_override",
      target_table: "applications",
      target_id: id,
      before_data: auditOf(before),
      after_data: auditOf(saved),
      notes: hasVerification ? "Verification: " + patch.verification_status.replace("_", " ") : (adminScores ? "Staff pre-score " + adminScores.total : "Staff pre-score removed"),
    }),
  }).catch((err) => console.error("audit_log insert failed (non-fatal):", err));

  return reply(200, { ok: true, id, ...saved });
};
