/**
 * Tests for the admin gate: local calls pass, the internet needs a session.
 *
 * There is no test runner in this repo, so it is bundled and run directly:
 *
 *   cd artifacts/api-server
 *   npx esbuild src/middlewares/adminAuth.test.ts --bundle --platform=node --format=esm \
 *     --packages=external --outfile=dist/adminAuth.test.mjs \
 *     && node dist/adminAuth.test.mjs
 *
 * Why it matters: from 2026-11-18 to 2026-12-04 `requireAdmin` was `next()` and every route
 * under it answered 200 to the open internet -- 28 write routes, including one that pushes a
 * notification to every listener's phone. The gate is back as of 2026-12-04, keyed on a
 * header nginx sets. If that key is ever wrong, the failure is silent and total, so it is
 * pinned here rather than trusted.
 */
import crypto from "node:crypto";

process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-for-this-file-only";

const { requireAdmin, fromInternet, hasValidSession, ADMIN_COOKIE } =
  await import("./adminAuth.js");

let failures = 0;
function ok(label: string, cond: boolean, extra = "") {
  console.log((cond ? "  ok   " : "  FAIL ") + label + (cond ? "" : "  -- " + extra));
  if (!cond) failures++;
}

function signed(expiresAt: number): string {
  const payload = `${expiresAt}`;
  const sig = crypto.createHmac("sha256", process.env.SESSION_SECRET as string)
    .update(payload).digest("hex");
  return `${payload}.${sig}`;
}

function call(headers: Record<string, string>, cookies: Record<string, string> = {}) {
  const req = { headers, cookies } as any;
  const out: { status?: number; body?: unknown; passed: boolean } = { passed: false };
  const res = {
    status(code: number) { out.status = code; return this; },
    json(body: unknown) { out.body = body; return this; },
  } as any;
  requireAdmin(req, res, () => { out.passed = true; });
  return out;
}

const FRESH = signed(Date.now() + 60_000);
const STALE = signed(Date.now() - 60_000);

console.log("The admin gate");

// On the box: this is every cron job and lib/app_card_sweep.py, which hit 127.0.0.1:5601.
ok("a call made on the box passes with no password", call({}).passed);
ok("...and is not asked for a session", call({}).status === undefined);

// From the internet: nginx always stamps these.
ok("x-forwarded-for alone is refused", call({"x-forwarded-for": "1.2.3.4"}).status === 401);
ok("x-real-ip alone is refused", call({"x-real-ip": "1.2.3.4"}).status === 401);
ok("the refusal says unauthorized and nothing else",
   JSON.stringify(call({"x-forwarded-for": "1.2.3.4"}).body) === '{"error":"unauthorized"}',
   JSON.stringify(call({"x-forwarded-for": "1.2.3.4"}).body));

// With a real session it is let through, which is how the Control Room keeps working.
ok("a valid session from the internet passes",
   call({"x-forwarded-for": "1.2.3.4"}, {[ADMIN_COOKIE]: FRESH}).passed);
ok("an expired session does not",
   call({"x-forwarded-for": "1.2.3.4"}, {[ADMIN_COOKIE]: STALE}).status === 401);
ok("a forged signature does not",
   call({"x-forwarded-for": "1.2.3.4"},
        {[ADMIN_COOKIE]: `${Date.now() + 60_000}.${"0".repeat(64)}`}).status === 401);
ok("a cookie with no signature does not",
   call({"x-forwarded-for": "1.2.3.4"}, {[ADMIN_COOKIE]: `${Date.now() + 60_000}`}).status === 401);

// The header cannot be used to claim you are local -- only to restrict yourself further.
ok("an empty x-forwarded-for is still treated as local, as nginx never sends one",
   call({"x-forwarded-for": ""}).passed);
ok("no cookie parser on the request does not crash it",
   (() => { const r = { headers: {"x-real-ip": "1.2.3.4"} } as any;
            let threw = false, status = 0;
            try { requireAdmin(r, {status(c: number){ status = c; return this; },
                                   json(){ return this; }} as any, () => {}); }
            catch { threw = true; }
            return !threw && status === 401; })());

// The two helpers /session answers from must agree with the gate, or the UI lies.
ok("fromInternet matches what the gate decided",
   fromInternet({headers: {"x-forwarded-for": "1.2.3.4"}} as any) === true &&
   fromInternet({headers: {}} as any) === false);
ok("hasValidSession accepts the fresh cookie only",
   hasValidSession({headers: {}, cookies: {[ADMIN_COOKIE]: FRESH}} as any) === true &&
   hasValidSession({headers: {}, cookies: {[ADMIN_COOKIE]: STALE}} as any) === false);

console.log(failures ? `\nFAILED: ${failures}` : "\nOK: all admin gate tests passed");
process.exit(failures ? 1 : 0);
