// Drives index.html in Chromium with a fake clock (Asia/Taipei) and stubbed rate sources, and reads what the
// page shows. Run with `npm test` (see CLAUDE.md, Testing). No request leaves the machine: every rate URL is routed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".webmanifest": "application/manifest+json", ".png": "image/png" };
let server, base, browser;

before(async () => {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(root, p === "/" ? "index.html" : p);
    fs.readFile(file, (err, data) => {
      res.writeHead(err ? 404 : 200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      res.end(data);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

const at = (local) => new Date(`${local}+08:00`);
const unix = (local) => Math.floor(at(local).getTime() / 1000);
// Made-up round rates (1 USD = ...): easy to check by hand.
const RATES = { USD: 1, TWD: 32, JPY: 150, CNY: 7.2, EUR: 0.9, KRW: 1400, HKD: 7.8, GBP: 0.8 };
const er = (updated, next, rates = RATES) => ({
  result: "success", time_last_update_unix: unix(updated), time_next_update_unix: unix(next), base_code: "USD", rates,
});
const fa = (date, rates = RATES) => ({
  date, usd: Object.fromEntries(Object.entries({ ...rates, BTC: 0.00001 }).map(([k, v]) => [k.toLowerCase(), v])),
});

/**
 * Opens the page at `time` in `context` (a new one when not given) with the rate sources answering `answers`
 * ({ er, jsd, pages }: a body, or a status number for an error). Returns the page, the request counts and a reader.
 */
async function open(time, answers, context) {
  context ??= await browser.newContext({ serviceWorkers: "block", timezoneId: "Asia/Taipei" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const hits = { er: 0, jsd: 0, pages: 0 };
  const route = (name) => async (r) => {
    hits[name]++;
    const a = answers[name];
    if (a === undefined || typeof a === "number") await r.fulfill({ status: a ?? 503, body: "error" });
    else await r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(a) });
  };
  await page.route("https://open.er-api.com/**", route("er"));
  await page.route("https://cdn.jsdelivr.net/**", route("jsd"));
  await page.route("https://latest.currency-api.pages.dev/**", route("pages"));
  await page.clock.install({ time: at(time) });
  await page.goto(base);
  await page.clock.runFor(500);
  await page.waitForFunction(() => !document.getElementById("refresh").disabled);
  const val = (c) => page.inputValue(`#in-${c}`);
  const text = (id) => page.textContent(`#${id}`);
  return { page, context, hits, errors, val, text };
}

test("first open fetches the day's rates and converts 1,000 TWD into every row", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  assert.equal(p.hits.er, 1);
  assert.equal(await p.val("TWD"), "1,000");
  assert.equal(await p.val("USD"), "31.25");
  assert.equal(await p.val("JPY"), "4,688");        // yen has no decimals
  assert.equal(await p.val("EUR"), "28.13");
  assert.equal(await p.text("rate-USD"), "1 USD ≈ 32 TWD");
  assert.equal(await p.text("rate-JPY"), "100 JPY ≈ 21.33 TWD");
  assert.equal(await p.text("rate-TWD"), "");
  assert.match(await p.text("when"), /匯率更新於 12\/15（二）08:00/);
  assert.match(await p.text("src"), /Exchange Rate API/);
  assert.deepEqual(p.errors, []);
  await p.context.close();
});

test("typing in any row converts the others right away (full-width digits too)", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  await p.page.fill("#in-USD", "100");
  assert.equal(await p.val("TWD"), "3,200");
  assert.equal(await p.val("JPY"), "15,000");
  assert.equal(await p.val("KRW"), "140,000");
  await p.page.fill("#in-JPY", "１０００");
  assert.equal(await p.val("TWD"), "213.33");
  assert.equal(await p.val("USD"), "6.67");
  await p.page.fill("#in-JPY", "abc");
  assert.equal(await p.val("TWD"), "");
  await p.context.close();
});

test("typing doesn't rewrite the rate date line, which a screen reader would read out again (aria-live)", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  await p.page.evaluate(() => { window.whenNode = document.getElementById("when").firstChild; window.srcNode = document.getElementById("src").firstChild; });
  await p.page.fill("#in-USD", "12");
  assert.equal(await p.val("TWD"), "384");
  assert.equal(await p.page.evaluate(() => document.getElementById("when").firstChild === window.whenNode && document.getElementById("src").firstChild === window.srcNode), true);
  // It still changes when what it says does: going offline
  await p.context.setOffline(true);
  await p.page.evaluate(() => window.dispatchEvent(new Event("offline")));
  assert.match(await p.text("when"), /目前離線/);
  assert.deepEqual(p.errors, []);
  await p.context.close();
});

test("rates are fetched once a day: reopening before the source's next update asks nothing", async () => {
  const answers = { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") };
  const p = await open("2026-12-15T09:00:00", answers);
  await p.page.fill("#in-USD", "10");
  await p.page.close();
  const again = await open("2026-12-15T22:00:00", answers, p.context);
  assert.equal(again.hits.er, 0);
  assert.equal(await again.val("USD"), "10");        // the last amount and row are kept
  assert.equal(await again.val("TWD"), "320");
  await again.page.close();
  answers.er = er("2026-12-16T08:00:02", "2026-12-17T08:10:00", { ...RATES, TWD: 31 });
  const next = await open("2026-12-16T09:00:00", answers, p.context);
  assert.equal(next.hits.er, 1);
  assert.equal(await next.val("TWD"), "310");
  assert.match(await next.text("when"), /12\/16（三）08:00/);
  await next.context.close();
});

test("when the main source fails, the backup source is used (and its second address)", async () => {
  const p = await open("2026-12-15T09:00:00", { er: 429, jsd: 500, pages: fa("2026-12-15") });
  assert.deepEqual([p.hits.er, p.hits.jsd, p.hits.pages], [1, 1, 1]);
  assert.equal(await p.val("USD"), "31.25");
  assert.match(await p.text("src"), /fawazahmed0/);
  assert.match(await p.text("when"), /匯率日期 12\/15（二），/);
  const options = await p.page.$$eval("#addSel option", (os) => os.map((o) => o.value));
  assert.ok(options.includes("GBP"));
  assert.ok(!options.includes("BTC"));                // codes without a currency name aren't offered
  await p.context.close();
});

test("an older day from the backup source (a stale cache) never replaces newer rates", async () => {
  const answers = { er: 429, jsd: fa("2026-12-16", { ...RATES, TWD: 31 }) };
  const p = await open("2026-12-16T09:00:00", answers);
  await p.page.fill("#in-USD", "10");
  await p.page.close();
  answers.jsd = fa("2026-12-15");                    // a cache still serving yesterday's file
  const later = await open("2026-12-16T16:00:00", answers, p.context);
  assert.equal(later.hits.jsd, 1);
  assert.equal(await later.val("TWD"), "310");
  assert.match(await later.text("when"), /匯率日期 12\/16（三），/);
  await later.context.close();
});

test("with no network the saved rates keep working, marked as old after two days", async () => {
  const answers = { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") };
  const p = await open("2026-12-15T09:00:00", answers);
  await p.page.close();
  answers.er = 503;
  const later = await open("2026-12-18T12:00:00", answers, p.context);
  assert.equal(later.hits.er, 1);
  assert.equal(later.hits.jsd, 1);
  assert.equal(await later.val("USD"), "31.25");
  assert.match(await later.text("when"), /這是 3 天前的匯率/);
  // a failed try waits 15 minutes before the next one
  await later.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await later.page.clock.runFor(1000);
  assert.equal(later.hits.er, 1);
  await later.context.close();
});

test("opened offline, it doesn't try (which would hold the next try back 15 minutes) and fetches as soon as the network is back", async () => {
  const answers = { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") };
  const p = await open("2026-12-15T09:00:00", answers);
  await p.page.close();
  // navigator.onLine is false until the test says the network is back
  await p.context.addInitScript(() => {
    window.__offline = true;
    Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => !window.__offline });
  });
  answers.er = 503;                                  // the network really is down
  const later = await open("2026-12-18T12:00:00", answers, p.context);
  assert.equal(later.hits.er, 0);
  assert.equal(await later.val("USD"), "31.25");     // the saved rates keep working
  assert.match(await later.text("when"), /目前離線/);
  await later.page.click("#refresh");
  assert.equal(await later.text("note"), "目前離線，連上網路後會自動抓。");
  assert.equal(later.hits.er, 0);
  answers.er = er("2026-12-18T08:00:02", "2026-12-19T08:10:00", { ...RATES, TWD: 31 });
  await later.page.evaluate(() => { window.__offline = false; window.dispatchEvent(new Event("online")); });
  await later.page.clock.runFor(500);
  await later.page.waitForFunction(() => !document.getElementById("refresh").disabled);
  assert.equal(later.hits.er, 1);
  assert.equal(await later.val("USD"), "32.26");
  assert.deepEqual(later.errors, []);
  await later.context.close();
});

test("nothing saved and the sources don't answer: says so, and the rows stay empty", async () => {
  const p = await open("2026-12-15T09:00:00", {});
  assert.equal(await p.val("USD"), "");
  assert.match(await p.text("when"), /現在抓不到匯率/);   // online, so not "連上網路後"
  assert.deepEqual(p.errors, []);
  await p.context.close();
});

test("my currencies: add, move to the top as the home currency, remove", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  await p.page.click("#setBox summary");
  await p.page.selectOption("#addSel", "GBP");
  await p.page.click("#addBtn");
  assert.equal(await p.val("GBP"), "25");
  const codes = () => p.page.$$eval("#list .row", (rs) => rs.map((r) => r.dataset.c));
  assert.equal((await codes()).at(-1), "GBP");
  const focused = () => p.page.evaluate(() => document.activeElement.getAttribute("aria-label"));
  await p.page.click('button[aria-label="USD 往上移"]');
  assert.deepEqual((await codes()).slice(0, 2), ["USD", "TWD"]);
  assert.equal(await p.text("rate-TWD"), "100 TWD ≈ 3.125 USD");
  assert.equal(await focused(), "移除 USD");          // the list was rebuilt: focus stays on that row (its ↑ is off now)
  // 往上移 / 移除 are drawn line icons (an arrow, a cross), not ↑ / ✕ characters that change with the font; named by aria-label
  assert.equal(await p.page.textContent('button[aria-label="移除 JPY"]'), "");
  assert.match(await p.page.innerHTML('button[aria-label="移除 JPY"]'), /<svg[^>]*aria-hidden="true"[^>]*><path d="M6 6l12 12M18 6 6 18"/);
  assert.match(await p.page.innerHTML('button[aria-label="JPY 往上移"]'), /<path d="M12 19V5M6 11l6-6 6 6"/);
  await p.page.click('button[aria-label="移除 JPY"]');
  assert.ok(!(await codes()).includes("JPY"));
  assert.equal(await focused(), "移除 CNY");          // the next row
  await p.context.close();
});

test("amounts can be worked out: 100+50 converts 150, and leaving the row keeps the result", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  await p.page.fill("#in-USD", "100+50");
  assert.equal(await p.val("TWD"), "4,800");
  assert.equal(await p.text("rate-USD"), "= 150 USD");
  await p.page.fill("#in-USD", "（100＋50）÷3");   // full-width too
  assert.equal(await p.val("TWD"), "1,600");
  await p.page.fill("#in-USD", "1200×2+");          // a trailing operator is left out while typing
  assert.equal(await p.val("TWD"), "76,800");
  await p.page.locator("#in-USD").blur();
  assert.equal(await p.val("USD"), "2,400");
  await p.context.close();
});

test("a small line under a row coming or going (= 1,550 TWD) doesn't move the rows below it", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  const top = () => p.page.$eval('.row[data-c="USD"]', (e) => e.getBoundingClientRect().top);
  const h = (c) => p.page.$eval(`#rate-${c}`, (e) => e.getBoundingClientRect().height);
  await p.page.fill("#in-TWD", "1000");
  assert.equal(await p.text("rate-TWD"), "");
  const before = await top(), empty = await h("TWD");
  await p.page.fill("#in-TWD", "1200+350");
  assert.equal(await p.text("rate-TWD"), "= 1,550 TWD");
  assert.equal(await h("TWD"), empty);               // an empty line is already one line tall
  assert.equal(await top(), before);
  assert.equal(await h("USD"), empty);
  await p.context.close();
});

test("the + − × ÷ keys show under the row being typed in and add to the end of what's there", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  await p.page.focus("#in-USD");                     // focusing selects 31.25
  assert.ok(await p.page.isVisible('.row[data-c="USD"] .ops'));
  await p.page.locator(".ops button", { hasText: "+" }).click();
  await p.page.keyboard.type("10");
  assert.equal(await p.val("USD"), "31.25+10");
  assert.equal(await p.val("TWD"), "1,320");
  await p.page.locator("#in-USD").blur();
  assert.ok(!(await p.page.isVisible(".ops")));
  await p.context.close();
});

test("on a 320 px phone the + − × ÷ ( ) keys fit inside the card", async () => {
  const context = await browser.newContext({ serviceWorkers: "block", timezoneId: "Asia/Taipei", viewport: { width: 320, height: 640 } });
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") }, context);
  await p.page.focus("#in-USD");
  const box = await p.page.evaluate(() => {
    const ops = document.querySelector(".ops"), keys = ops.querySelectorAll("button");
    return { right: ops.getBoundingClientRect().right, last: keys[keys.length - 1].getBoundingClientRect().right, first: keys[0].getBoundingClientRect().width, page: document.documentElement.scrollWidth };
  });
  assert.ok(box.last <= box.right + 0.5, JSON.stringify(box));
  assert.ok(box.page <= 320, JSON.stringify(box));
  assert.ok(box.first >= 36, JSON.stringify(box));   // still a fair tap target
  await p.context.close();
});

test("on a computer the rows sit on the left with the rate info and settings beside them; on a phone it is one column", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  const boxes = () => p.page.evaluate(() => Object.fromEntries(["header", "#list", ".info", "#setBox"].map((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return [sel, { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), bottom: Math.round(r.bottom) }];
  })));
  await p.page.setViewportSize({ width: 1280, height: 800 });
  let b = await boxes();
  assert.ok(b[".info"].x >= b["#list"].x + b["#list"].w, JSON.stringify(b));
  assert.equal(b[".info"].y, b["#list"].y);
  assert.equal(b["#setBox"].x, b[".info"].x);
  assert.ok(Math.abs(b["#setBox"].y - b[".info"].bottom - 16) <= 1, JSON.stringify(b));   // straight under the info, one gap
  assert.ok(b.header.w <= 1040 && b.header.w >= b["#list"].w + b[".info"].w, JSON.stringify(b));
  const infoLook = () => p.page.evaluate(() => { const s = getComputedStyle(document.querySelector(".info")); return { bg: s.backgroundColor, radius: s.borderTopLeftRadius, size: s.fontSize, pad: s.paddingTop }; });
  let look = await infoLook();
  assert.notEqual(look.bg, "rgba(0, 0, 0, 0)", JSON.stringify(look));   // a card on a computer
  assert.deepEqual([look.radius, look.size, look.pad], ["24px", "14.4px", "14px"], JSON.stringify(look));
  await p.page.setViewportSize({ width: 390, height: 844 });
  look = await infoLook();
  assert.deepEqual(look, { bg: "rgba(0, 0, 0, 0)", radius: "0px", size: "13.12px", pad: "0px" }, JSON.stringify(look));   // plain small text on a phone, as before
  b = await boxes();
  for (const sel of [".info", "#setBox"]) assert.equal(b[sel].x, b["#list"].x, sel);
  assert.ok(Math.abs(b[".info"].y - b["#list"].bottom - 16) <= 1, JSON.stringify(b));
  assert.ok(Math.abs(b["#setBox"].y - b[".info"].bottom - 16) <= 1, JSON.stringify(b));
  assert.equal(b["#list"].w, b.header.w);
  assert.deepEqual(p.errors, []);
  await p.context.close();
});

test("with a card fee set, typing a foreign amount shows what the card charges in the home currency", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  assert.equal(await p.text("rate-TWD"), "");
  await p.page.click("#setBox summary");
  await p.page.fill("#fee", "1.5");
  await p.page.fill("#in-USD", "100");
  assert.equal(await p.val("TWD"), "3,200");
  assert.equal(await p.text("rate-TWD"), "刷卡約 3,248 TWD（含 1.5% 手續費）");
  await p.page.fill("#in-TWD", "100");
  assert.equal(await p.text("rate-TWD"), "");          // typing the home currency itself: nothing to add
  await p.page.fill("#fee", "abc");                  // not a fee: counts as 0, and the field says so on leaving it
  await p.page.fill("#in-USD", "100");
  assert.equal(await p.text("rate-TWD"), "");
  assert.equal(await p.page.inputValue("#fee"), "0");
  await p.context.close();
});

test("the fee field looks focused the way the amount rows do (accent edge, no amber ring)", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  const look = (sel) => p.page.$eval(sel, (e) => { const s = getComputedStyle(e); return { outline: s.outlineStyle, edge: s.borderTopColor, bg: s.backgroundColor }; });
  await p.page.focus("#in-USD");
  const row = await look("#in-USD");
  await p.page.click("#setBox summary");
  await p.page.focus("#fee");
  const fee = await look("#fee");
  assert.equal(fee.outline, "none");
  assert.equal(fee.edge, row.edge);
  assert.equal(fee.bg, row.bg);
  assert.deepEqual(p.errors, []);
  await p.context.close();
});

test("a price pasted with its currency sign still converts, and a worked-out amount rounds to the currency's decimals", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  await p.page.fill("#in-TWD", "NT$1,200");
  assert.equal(await p.val("USD"), "37.5");
  await p.page.fill("#in-JPY", "¥1,280");
  assert.equal(await p.val("TWD"), "273.07");
  await p.page.fill("#in-USD", "US$100");
  assert.equal(await p.val("TWD"), "3,200");
  await p.page.fill("#in-EUR", "€12,99");             // a comma then one or two digits is a decimal comma, as in much of Europe
  assert.equal(await p.val("TWD"), "461.87");
  await p.page.fill("#in-EUR", "1.234,56");
  assert.equal(await p.val("TWD"), "43,895.47");
  await p.page.fill("#in-USD", "USD 12.99");          // a currency code or Chinese name is dropped too
  assert.equal(await p.val("TWD"), "415.68");
  await p.page.fill("#in-USD", "5 美元");
  assert.equal(await p.val("TWD"), "160");
  await p.page.fill("#in-TWD", "1,200 新台幣");
  assert.equal(await p.val("USD"), "37.5");
  await p.page.fill("#in-JPY", "1000÷3");             // yen has no decimals
  assert.equal(await p.text("rate-JPY"), "= 333 JPY");
  await p.page.locator("#in-JPY").blur();
  assert.equal(await p.val("JPY"), "333");
  await p.page.fill("#in-USD", "1.23456");            // a typed amount stays as typed
  await p.page.locator("#in-USD").blur();
  assert.equal(await p.val("USD"), "1.23456");
  await p.context.close();
});

test("the check button says what it found", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  await p.page.click("#refresh");
  assert.match(await p.text("note"), /剛剛才檢查過/);
  assert.equal(p.hits.er, 1);
  await p.page.clock.runFor(61000);
  await p.page.click("#refresh");
  await p.page.clock.runFor(500);
  await p.page.waitForFunction(() => !document.getElementById("refresh").disabled);
  assert.equal(p.hits.er, 2);
  assert.equal(await p.text("note"), "已經是最新的匯率了，下次更新約 12/16（三）08:10。");
  await p.context.close();
});

test("open in two tabs: a currency added in one shows in the other, and typing there doesn't write it away", async () => {
  const answers = { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") };
  const a = await open("2026-12-15T09:00:00", answers);
  const b = await open("2026-12-15T09:00:00", answers, a.context);
  await a.page.click("#setBox summary");
  await a.page.selectOption("#addSel", "GBP");
  await a.page.click("#addBtn");
  await b.page.waitForSelector("#in-GBP");
  assert.equal(await b.val("GBP"), "25");
  await b.page.fill("#in-USD", "10");
  const saved = await b.page.evaluate(() => JSON.parse(localStorage.getItem("currency-converter-v1")));
  assert.equal(saved.list.at(-1), "GBP");
  assert.equal(saved.amount, "10");
  await a.page.waitForFunction(() => document.getElementById("in-TWD").value === "320");   // the other tab follows the amount too
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
  await a.context.close();
});

// The colours a page shows: the ground (html background), body text, small text, and the theme-color its system setting picks.
async function colours(page, small) {
  return page.evaluate((small) => {
    const rgb = (s) => s.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
    const ground = rgb(getComputedStyle(document.documentElement).backgroundColor);
    const ink = rgb(getComputedStyle(document.body).color);
    const muted = rgb(getComputedStyle(document.querySelector(small)).color);
    const meta = [...document.querySelectorAll('meta[name="theme-color"]')].find((m) => !m.media || matchMedia(m.media).matches);
    return { ground: lum(ground), ink: lum(ink), body: ratio(ink, ground), small: ratio(muted, ground), theme: meta?.content };
  }, small);
}

test("look: a light system setting gets a light ground and dark text; dark stays the night-sky look", async () => {
  for (const colorScheme of ["light", "dark"]) {
    const context = await browser.newContext({ serviceWorkers: "block", timezoneId: "Asia/Taipei", colorScheme });
    const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") }, context);
    const c = await colours(p.page, ".info");
    if (colorScheme === "light") {
      assert.ok(c.ground > 0.75 && c.ink < 0.05, JSON.stringify(c));
      assert.equal(c.theme, "#e8eef8");
    } else {
      assert.ok(c.ground < 0.01 && c.ink > 0.85, JSON.stringify(c));
      assert.equal(c.theme, "#0b1220");
    }
    assert.ok(c.body >= 4.5 && c.small >= 4.5, JSON.stringify(c));
    assert.deepEqual(p.errors, []);
    await context.close();
  }
});

test("我的幣別's fold mark is a drawn ＋ / － line icon, not the font's full-width character", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  const mark = () => p.page.$eval("#setBox > summary", (e) => { const s = getComputedStyle(e, "::after"); return { content: s.content, mask: s.maskImage || s.webkitMaskImage, w: s.width }; });
  const closed = await mark();
  assert.equal(closed.content, '""');
  assert.match(closed.mask, /M12 5v14M5 12h14/);
  assert.equal(closed.w, "18px");
  await p.page.click("#setBox > summary");
  assert.doesNotMatch((await mark()).mask, /M12 5v14/);
  assert.deepEqual(p.errors, []);
  await p.context.close();
});

test("buttons, the + − × ÷ keys and the fold line aren't selected by a long press; amounts and rate lines still are", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  await p.page.click(".row input");
  const sel = (q) => p.page.$eval(q, (e) => getComputedStyle(e).userSelect);
  for (const q of [".ops button", "#clear", "#refresh", "#addBtn", "#setBox > summary"]) assert.equal(await sel(q), "none", q);
  for (const q of [".row .code", ".row .rate", ".row input", "#when", "#fee"]) assert.notEqual(await sel(q), "none", q);
  assert.deepEqual(p.errors, []);
  await p.context.close();
});

// What runs past its card or off the page, or is squeezed to a sliver (a word a character to a line), read in the page.
// A phone zoomed to 150 % / 200 % is the same page at 2/3 / 1/2 the width in CSS px (390 -> 260 / 195).
const OVERFLOW = () => {
  const out = [], vw = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > vw + 1) out.push(`page ${document.documentElement.scrollWidth} px wide in ${vw}`);
  const name = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\s+/).join(".") : "") + ` "${e.textContent.trim().slice(0, 12)}"`;
  for (const e of document.querySelectorAll(".wrap *")) {
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || e.closest("[hidden], option")) continue;
    const box = e.parentElement.closest(".card, header");
    if (box) {
      const b = box.getBoundingClientRect();
      if (r.right > b.right + 1 || r.left < b.left - 1) out.push(`${name(e)} ${Math.round(r.left)}–${Math.round(r.right)} outside ${Math.round(b.left)}–${Math.round(b.right)}`);
    }
    const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length >= 2);
    const fs = parseFloat(getComputedStyle(e).fontSize);
    if (own && r.width < fs * 1.2) out.push(`${name(e)} squeezed to ${Math.round(r.width)} px`);   // under a character wide: a word a character to a line
    if (e.tagName === "INPUT" && e.type === "text" && e.scrollWidth > e.clientWidth + 1) out.push(`${name(e)} value cut: ${e.scrollWidth} in ${e.clientWidth}`);
  }
  return out;
};

test("zoomed to 150 % and 200 % on a phone (260 / 195 px), the rows, keys and settings stay inside their cards; 320 px is as before", async () => {
  const p = await open("2026-12-15T09:00:00", { er: er("2026-12-15T08:00:02", "2026-12-16T08:10:00") });
  await p.page.evaluate(() => { document.getElementById("setBox").open = true; });
  await p.page.fill("#fee", "1.5");
  await p.page.focus("#in-TWD");
  await p.page.keyboard.type("31234");   // replaces the selected 1,000: 976.06 in USD, 1,366,475 in KRW
  const bad = [];
  for (const width of [260, 195]) {
    await p.page.setViewportSize({ width, height: Math.round(width * 844 / 390) });
    for (const b of await p.page.evaluate(OVERFLOW)) bad.push(`at ${width} px: ${b}`);
  }
  assert.deepEqual(bad, [], bad.join("\n"));
  // At 320 px the code and amount still share a row, and the keys one line
  await p.page.setViewportSize({ width: 320, height: 640 });
  const row = await p.page.evaluate(() => {
    const r = document.querySelector('.row[data-c="USD"]'), keys = [...document.querySelectorAll(".ops button")].map((b) => Math.round(b.getBoundingClientRect().top));
    return { code: Math.round(r.querySelector(".code").getBoundingClientRect().top), input: Math.round(r.querySelector("input").getBoundingClientRect().top), keyRows: new Set(keys).size };
  });
  assert.ok(Math.abs(row.code - row.input) < 20, JSON.stringify(row));
  assert.equal(row.keyRows, 1, JSON.stringify(row));
  assert.deepEqual(p.errors, []);
  await p.context.close();
});
