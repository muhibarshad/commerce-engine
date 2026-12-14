/**
 * Small in-memory cache for public, read-only API responses.
 *
 * Every page load fires many small public requests (settings, theme,
 * categories, product lists). Each one used to go to the database, and with a
 * remote database (for example Supabase in another region) each round trip
 * adds noticeable delay. Caching them for a short time removes most of that.
 *
 * Safety:
 * - Only GET requests without an Authorization header are cached, so admin and
 *   logged-in views are never served from the cache.
 * - Any successful write (POST/PATCH/PUT/DELETE) clears the whole cache, so
 *   admin changes show up straight away.
 */
import { Request, Response, NextFunction } from "express";

interface Entry {
  expires: number;
  status: number;
  body: unknown;
}

const store = new Map<string, Entry>();
const MAX_ENTRIES = 500;

export const clearResponseCache = () => store.clear();

export const responseCache =
  (ttlSeconds = 60) =>
  (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" || req.headers.authorization) return next();

    const key = req.originalUrl;
    const hit = store.get(key);
    if (hit && hit.expires > Date.now()) {
      res.setHeader("X-Cache", "HIT");
      return res.status(hit.status).json(hit.body);
    }

    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        if (store.size >= MAX_ENTRIES) {
          const oldest = store.keys().next().value;
          if (oldest !== undefined) store.delete(oldest);
        }
        store.set(key, {
          expires: Date.now() + ttlSeconds * 1000,
          status: res.statusCode,
          body,
        });
      }
      res.setHeader("X-Cache", "MISS");
      return originalJson(body);
    };
    next();
  };

/** Clears the cache after any successful write, so admin edits show at once. */
const READ_ONLY_POSTS = ["/api/v1/assistant/"];

export const invalidateCacheOnWrite = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    return next();
  }
  // Read-only POSTs that change no catalogue data
  if (READ_ONLY_POSTS.some((path) => req.originalUrl.startsWith(path))) {
    return next();
  }
  res.on("finish", () => {
    if (res.statusCode < 400) clearResponseCache();
  });
  next();
};
