import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";

export const ADMIN_COOKIE = "ejazz_admin_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

function getSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("SESSION_SECRET must be set");
  }
  return secret;
}

export function signSession(): { token: string; maxAgeMs: number } {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload = `${expiresAt}`;
  const sig = crypto.createHmac("sha256", getSecret()).update(payload).digest("hex");
  return { token: `${payload}.${sig}`, maxAgeMs: SESSION_TTL_MS };
}

function verifySession(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto.createHmac("sha256", getSecret()).update(payload).digest("hex");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return false;
  return Number(payload) > Date.now();
}

/**
 * Did this call arrive from the internet, rather than being made on the box?
 *
 * nginx sets both headers on everything it proxies (`proxy_set_header` at the http level in
 * /etc/nginx-ejazz/nginx.conf, inherited by `/api/admin/`). A call made on the box straight to
 * `127.0.0.1:5601` carries neither. It cannot be spoofed open, only shut: inventing the header
 * gets you treated as the internet.
 */
export function fromInternet(req: Request): boolean {
  return Boolean(req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
}

/** Is there a signed, unexpired admin session cookie on this request? */
export function hasValidSession(req: Request): boolean {
  return verifySession(req.cookies?.[ADMIN_COOKIE]);
}

/**
 * Local calls pass. Calls that arrived from the internet must carry a valid admin session.
 *
 * HOW A CALL IS TOLD APART. nginx sets `X-Forwarded-For` and `X-Real-IP` on everything it
 * proxies (`proxy_set_header` at the http level in /etc/nginx-ejazz/nginx.conf, inherited by
 * the `/api/admin/` location, which overrides nothing). A call made on the box straight to
 * `127.0.0.1:5601` -- which is what every cron job and `lib/app_card_sweep.py` does -- carries
 * neither. So the box keeps working with no password, and the internet does not.
 *
 * It cannot be spoofed open, only shut: a client that invents an `X-Forwarded-For` is treated
 * as the internet and asked for a session. `$proxy_add_x_forwarded_for` appends to whatever
 * the client sent, so the header is never empty for a proxied request.
 *
 * And the back door is closed: the service binds `127.0.0.1:5601` only and nginx itself binds
 * `127.0.0.1:8091`, so nothing off-box can reach either directly and skip this.
 *
 * WHY THIS, AND NOT THE PASSWORD AS IT WAS. On 2026-11-18 the owner had the gate removed
 * because it made him type a password on his own machine. That left every route below
 * reachable by anyone: 28 write routes, among them `PUT /app-config`, the delete routes for
 * shows, hosts and content, and `POST /song-facts/:id/push`, which sends a notification to
 * every listener's phone. On 2026-12-04 he asked for it closed. This is the setting that
 * gives him both -- no password from the box, a password from everywhere else.
 *
 * `/login`, `/logout` and `/session` are declared ABOVE `router.use(requireAdmin)` in
 * routes/admin.ts, so they stay reachable and he can still sign in to the Control Room.
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!fromInternet(req) || hasValidSession(req)) {
    next();
    return;
  }
  res.status(401).json({ error: "unauthorized" });
}
