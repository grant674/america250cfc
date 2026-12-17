// ============================================================
// America250 CFC — Admin: attachments on one application
// GET ?id=<application uuid>
// Lists the files the applicant uploaded with the application and
// returns a short-lived signed link for each. The storage bucket
// (application-attachments) is private; the links are made with the
// service-role key and expire after LINK_SECONDS.
// Cookie-gated by admin password. Staff only: judges never see
// attachments, which usually name the organization.
// ============================================================

import { createHmac, timingSafeEqual } from "node:crypto";

const SUPABASE_URL = "https://emhcsinxtxshdgiceofa.supabase.co";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const BUCKET = "application-attachments";
const LINK_SECONDS = 900; // 15 minutes
// Types a browser can show safely in a tab. Anything else is download-only.
const INLINE_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "video/mp4"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function constantTimeEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
function adminToken(password) {
  // Cookie = HMAC-SHA256( NN_AUTH_SECRET, "nn-admin-v1:" + password ).
  // Knowing the password alone isn't enough to forge a cookie — also need
  // the server-side secret. See netlify/edge-functions/auth.ts for the
  // rationale (defense in depth against password-leak cookie forgery).
  const secret = process.env.NN_AUTH_SECRET;
  if (!secret) throw new Error("NN_AUTH_SECRET not configured");
  return createHmac("sha256", secret).update("nn-admin-v1:" + password).digest("hex");
}
function parseCookieValues(cookieHeader, name) {
  // Return EVERY value for `name` in the Cookie header. Browsers usually
  // send one, but RFC 6265 permits multiple, and a hostile party who can
  // plant a cookie via tossing could prepend a junk value. Collect all and
  // let the caller accept any that validates against the expected token.
  if (!cookieHeader) return [];
  const re = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`, "g");
  const out = [];
  let m;
  while ((m = re.exec(cookieHeader)) !== null) {
    if (m[1] && m[1].length > 0) out.push(m[1]);
  }
  return out;
}
// Constant-time: walk all candidates even after a hit so timing reveals
// only the count, not which (or whether) one matched.
function anyConstantTimeEq(candidates, expected) {
  let found = false;
  for (const c of candidates) {
    if (constantTimeEq(c, expected)) found = true;
  }
  return found;
}
function jsonResponse(s, b) {
  return { statusCode: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(b) };
}


// Origin/Referer enforcement (defense-in-depth against CSRF).
// SameSite=Strict on the admin cookie should already prevent a cross-site
// browser from sending it, but a belt-and-suspenders Origin check stops
// any request that explicitly declares a foreign origin from reaching the
// service-role mutation path. Missing both headers is allowed — that's
// the curl/server-to-server case which still has to clear the cookie check.
const ALLOWED_ORIGIN = "https://america250cfc.org";
function originAllowed(event) {
  const headers = event.headers || {};
  const origin = headers.origin || headers.Origin || "";
  const referer = headers.referer || headers.Referer || "";
  if (origin) return origin === ALLOWED_ORIGIN;
  if (referer) return referer === ALLOWED_ORIGIN || referer.startsWith(ALLOWED_ORIGIN + "/");
  return true; // no Origin & no Referer → not a browser request, cookie check still gates
}

export const handler = async (event) => {
  if (event.httpMethod && event.httpMethod !== "GET") return jsonResponse(405, { error: "method_not_allowed" });
  if (!SUPABASE_SERVICE_ROLE_KEY) return jsonResponse(500, { error: "config" });
  if (!ADMIN_PASSWORD) return jsonResponse(500, { error: "config" });

  const candidates = parseCookieValues(event.headers.cookie || event.headers.Cookie || "", "nn_admin");
  if (!anyConstantTimeEq(candidates, adminToken(ADMIN_PASSWORD))) {
    return jsonResponse(401, { error: "unauthorized" });
  }
  if (!originAllowed(event)) {
    return jsonResponse(403, { error: "forbidden_origin" });
  }

  const id = ((event.queryStringParameters || {}).id || "").toLowerCase();
  if (!UUID_RE.test(id)) return jsonResponse(400, { error: "invalid_id" });

  const sbHeaders = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
  };

  const listRes = await fetch(
    `${SUPABASE_URL}/rest/v1/application_attachments?application_id=eq.${id}&select=storage_path,filename,mime_type,size_bytes&order=storage_path.asc`,
    { headers: sbHeaders },
  );
  if (!listRes.ok) {
    console.error("admin-attachments list failed:", listRes.status, await listRes.text());
    return jsonResponse(502, { error: "fetch_failed" });
  }
  // Only files under this application's own folder, whatever the row says.
  const rows = (await listRes.json()).filter((r) => typeof r.storage_path === "string" && r.storage_path.startsWith(id + "/"));
  if (rows.length === 0) return jsonResponse(200, { id, attachments: [], expires_in: LINK_SECONDS });

  // One request signs every file. If that fails, or leaves a file out, sign
  // that file on its own, so one bad path cannot hide the others.
  const jsonHeaders = { ...sbHeaders, "Content-Type": "application/json" };
  const byPath = new Map();
  try {
    const signRes = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ expiresIn: LINK_SECONDS, paths: rows.map((r) => r.storage_path) }),
    });
    if (signRes.ok) {
      const signed = await signRes.json();
      for (const s of Array.isArray(signed) ? signed : []) {
        const u = s && (s.signedURL || s.signedUrl);
        if (s && typeof s.path === "string" && typeof u === "string") byPath.set(s.path, u);
      }
    } else {
      console.error("admin-attachments batch sign failed:", signRes.status, await signRes.text());
    }
  } catch (err) {
    console.error("admin-attachments batch sign error:", err?.message || err);
  }
  await Promise.all(rows.filter((r) => !byPath.has(r.storage_path)).map(async (r) => {
    try {
      const enc = r.storage_path.split("/").map(encodeURIComponent).join("/");
      const one = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}/${enc}`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ expiresIn: LINK_SECONDS }),
      });
      if (!one.ok) { console.error("admin-attachments sign failed:", r.storage_path, one.status); return; }
      const j = await one.json();
      const u = j && (j.signedURL || j.signedUrl);
      if (typeof u === "string") byPath.set(r.storage_path, u);
    } catch (err) {
      console.error("admin-attachments sign error:", r.storage_path, err?.message || err);
    }
  }));

  const attachments = rows.map((r) => {
    const rel = byPath.get(r.storage_path);
    // The API returns a path relative to /storage/v1 (or, in some versions, a full URL).
    const base = !rel ? null : /^https:\/\//.test(rel) ? rel : `${SUPABASE_URL}/storage/v1${rel.startsWith("/") ? "" : "/"}${rel}`;
    const name = r.filename || r.storage_path.split("/").pop();
    return {
      filename: name,
      mime_type: r.mime_type || null,
      size_bytes: r.size_bytes ?? null,
      // null when the file is missing from storage.
      download_url: base ? `${base}${base.includes("?") ? "&" : "?"}download=${encodeURIComponent(name)}` : null,
      view_url: base && INLINE_TYPES.has(r.mime_type) ? base : null,
    };
  });

  return jsonResponse(200, { id, attachments, expires_in: LINK_SECONDS });
};
