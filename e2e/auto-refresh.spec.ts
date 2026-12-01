import { expect, test, type Page } from "@playwright/test";
import { closeDb, db } from "./support/db";
import { newOwner, type Owner } from "./support/owner";

/**
 * Auto-refresh: screens stay current without anyone pressing refresh.
 *
 * The server keeps one "something changed" marker per business, moved by any
 * successful action; open screens watch it and quietly refetch when it moves
 * (public/lib/autoRefresh.ts). These tests prove both halves.
 */
test.afterAll(closeDb);

const marker = async (request: any, o: Owner) => (await (await request.get("/api/changes", { headers: o.headers })).json()).at as string | null;
const product = (extra: object = {}) => ({ name: `Item ${Math.random().toString(36).slice(2, 8)}`, category: "General", price: 1000, openingStock: 10, ...extra });

async function openAs(page: Page, o: Owner, path: string) {
  await page.addInitScript((t) => { localStorage.setItem("startrack.token", t); localStorage.setItem("startrack.tour.done", "1"); }, o.token);
  await page.goto(path);
}

test.describe("the 'something changed' marker", () => {
  test("moves when anything is successfully changed, and not for reads, failures or chat", async ({ request }) => {
    const o = await newOwner(request);
    const t0 = await marker(request, o);

    await request.get("/api/products", { headers: o.headers });                       // a read
    expect(await marker(request, o)).toBe(t0);

    const bad = await request.post("/api/products", { headers: o.headers, data: { name: "" } });   // a refused write
    expect(bad.status()).toBe(400);
    expect(await marker(request, o)).toBe(t0);

    await request.post("/api/chat/messages", { headers: o.headers, data: { room: "team", text: "hello" } });   // chat has its own live updates
    expect(await marker(request, o)).toBe(t0);

    const made = await request.post("/api/products", { headers: o.headers, data: product() });        // a real action
    expect(made.status()).toBe(201);
    await expect.poll(() => marker(request, o)).not.toBe(t0);

    // ...and each further action moves it again.
    const t1 = await marker(request, o);
    const p = (await made.json()).product;
    expect((await request.post("/api/sales", { headers: o.headers, data: { items: [{ productId: p.id, qty: 1 }], payments: [{ method: "cash", amount: 1000 }], discount: 0, clientSaleId: `ar-${Date.now()}` } })).status()).toBe(201);
    await expect.poll(() => marker(request, o)).not.toBe(t1);
  });

  test("is per business, and only for people signed in to that business's own account", async ({ request }) => {
    const a = await newOwner(request);
    const b = await newOwner(request);
    const bBefore = await marker(request, b);
    await request.post("/api/products", { headers: a.headers, data: product() });
    await expect.poll(() => marker(request, a)).not.toBeNull();
    expect(await marker(request, b)).toBe(bBefore);                                    // another business is untouched

    // You can't read another account's business.
    const foreign = await request.get("/api/changes", { headers: { ...b.headers, "x-business-id": a.businessId } });
    expect(foreign.status()).toBe(403);
    expect((await request.get("/api/changes")).status()).toBe(401);                   // and you must be signed in
  });

  test("a customer's online order moves the owner's marker, with no staff request behind it", async ({ request }) => {
    const o = await newOwner(request, "o", "business");
    const slug = `ar-${Date.now().toString(36)}`;
    // A published page with the online store switched on.
    await (await db()).collection("businesses").updateOne(
      { _id: new (await import("mongoose")).default.Types.ObjectId(o.businessId) },
      { $set: { "site.enabled": true, "site.slug": slug, "site.storefront": { enabled: true, acceptingOrders: true, pickup: true, delivery: false, payAtPickup: true, payOnDelivery: false, transfer: false } } }
    );
    const before = await marker(request, o);
    const reg = await request.post(`/api/public/store/${slug}/auth/register`, { data: { name: "Chidi", email: `chidi-${Date.now()}@example.test`, phone: "08035551234", password: "ShopPass123" } });
    expect(reg.status(), await reg.text()).toBe(201);
    await expect.poll(() => marker(request, o)).not.toBe(before);                      // a new website customer is a change
  });
});

test.describe("on screen", () => {
  test("a sale made elsewhere appears on an open sales screen, with no reload", async ({ page, request }) => {
    const o = await newOwner(request);
    const p = (await (await request.post("/api/products", { headers: o.headers, data: product() })).json()).product;
    await openAs(page, o, "/app/sales");
    await expect(page.getByRole("heading", { name: "Sales History" })).toBeVisible();

    // Someone else (another till, another phone) rings up a sale.
    const sold = await request.post("/api/sales", { headers: o.headers, data: { items: [{ productId: p.id, qty: 2 }], payments: [{ method: "cash", amount: 2000 }], discount: 0, clientSaleId: `live-${Date.now()}` } });
    expect(sold.status()).toBe(201);
    const saleNo = (await sold.json()).sale.saleNo as string;

    // The open screen picks it up by itself.
    await expect(page.getByText(saleNo).first()).toBeVisible({ timeout: 30_000 });
  });

  test("your own action refreshes the screens within moments, without waiting for the next look", async ({ page, request }) => {
    const o = await newOwner(request);
    const p = (await (await request.post("/api/products", { headers: o.headers, data: product() })).json()).product;
    await openAs(page, o, "/app/sales");
    await expect(page.getByRole("heading", { name: "Sales History" })).toBeVisible();

    const sold = await request.post("/api/sales", { headers: o.headers, data: { items: [{ productId: p.id, qty: 1 }], payments: [{ method: "cash", amount: 1000 }], discount: 0, clientSaleId: `own-${Date.now()}` } });
    const saleNo = (await sold.json()).sale.saleNo as string;
    // What api() announces after any successful write in this window: the screens update well inside the 10-second look.
    await page.evaluate(() => window.dispatchEvent(new Event("st:changed")));
    await expect(page.getByText(saleNo).first()).toBeVisible({ timeout: 6_000 });
  });

  test("a background refresh never wipes what someone is in the middle of editing", async ({ page, request }) => {
    const o = await newOwner(request, "o", "business");
    await openAs(page, o, "/app/my-site");
    await page.getByRole("button", { name: /Online store/ }).click();
    const taking = page.getByRole("switch", { name: "Taking orders" });
    await expect(taking).toHaveAttribute("aria-checked", "true");
    await taking.click();                                                            // an unsaved change to the draft
    await expect(taking).toHaveAttribute("aria-checked", "false");

    // Something unrelated happens elsewhere, so this screen refetches its data in the background.
    let refetched = 0;
    page.on("request", (r) => { if (r.url().includes("/api/site/storefront") && r.method() === "GET") refetched++; });
    await request.post("/api/products", { headers: o.headers, data: product() });
    await expect.poll(() => refetched, { timeout: 30_000 }).toBeGreaterThan(0);        // it really did refresh...
    await expect(taking).toHaveAttribute("aria-checked", "false");                   // ...and the edit is still there
  });
});
