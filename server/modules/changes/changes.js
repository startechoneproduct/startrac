import mongoose from "mongoose";
import { Business } from "#modules/business/business.model.js";
import { Router } from "express";

/**
 * "Something changed" — the signal behind auto-refresh.
 *
 * Every business has one tiny marker: the time anything last changed in it.
 * Any successful action (a sale, a stock-in, an enrolment, a customer's online
 * order...) moves it forward. Open screens ask for it every few seconds, which
 * costs one cheap read, and fetch fresh data only when it has moved. That is
 * how a sale rung up on one till shows up on the manager's phone without anyone
 * pressing refresh.
 *
 * It is stored in the database, not in memory, so it stays right when the API
 * runs as several serverless instances.
 */
const markerSchema = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
  at: { type: Date, required: true },
});
const ChangeMarker = mongoose.model("ChangeMarker", markerSchema);

/** Moves a business's marker to now. Never throws and never waits: a missed beat is caught by the next action. */
export function noteChange(businessId) {
  if (!businessId) return;
  ChangeMarker.updateOne({ businessId }, { $set: { at: new Date() } }, { upsert: true }).catch(() => {});
}

// Actions that change nothing anyone else is looking at, or that have their own
// live updates (chat polls itself): they must not make every screen refetch.
const QUIET = [/^\/chat/, /^\/ai(\/|$)/, /^\/auth/, /^\/changes/, /^\/search/, /^\/notifications/, /^\/verify/, /^\/billing/, /^\/products\/photos\/(lookup|suggest)/];

/**
 * Express middleware, mounted once for the whole API: after any successful
 * write made inside a business, move that business's marker.
 */
export function trackChanges(req, res, next) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  // Read the path NOW: by the time the response finishes Express has put the full URL
  // back, and the patterns below are written against the path without "/api".
  const path = req.path;
  res.on("finish", () => {
    if (res.statusCode >= 400 || !req.ctx?.businessId) return; // failed, or not inside a business
    if (QUIET.some((rx) => rx.test(path))) return;
    noteChange(req.ctx.businessId);
  });
  next();
}

export const changesRouter = Router();

// GET /api/changes — when did anything last change in the business I'm looking at?
// Behind sign-in only (not the full tenant context): it is asked every few
// seconds by every open screen, so it does the least work that is still safe —
// check the business is on the caller's own account, then read one row.
changesRouter.get("/", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const id = req.headers["x-business-id"];
  if (!mongoose.isValidObjectId(id)) return res.json({ at: null });
  if (!(await Business.exists({ _id: id, accountId: req.auth.accountId }))) {
    return res.status(403).json({ error: "forbidden", message: "That business isn't on your account." });
  }
  const marker = await ChangeMarker.findOne({ businessId: id }).select("at").lean();
  res.json({ at: marker ? marker.at.toISOString() : null });
});
