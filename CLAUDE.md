# currency-converter

匯率換算機: type an amount in any currency's row and every other row shows it converted; the rates update once a day. A static PWA built like salary-meter (薪水跳表機): no build and no npm for the page itself (`package.json` is only for the tests): `index.html` (all HTML, CSS and JS), `sw.js` (offline), `manifest.webmanifest`, `icons/`. GitHub Pages publishes `main` to https://kelvinlifu.github.io/currency-converter/. Not one of the seven personal apps (no hub, no SQLite, no PIN).

## Working with the user

- Reply in Traditional Chinese; UI text is Traditional Chinese.
- Open changes as a PR; merging publishes them (Pages redeploys `main`), so merge when the user says so.

## Writing code

- Simplest thing that works; surgical changes that match the surrounding style (ES5 `var` and `function`, one IIFE, `$()` for `getElementById`).
- Reproduce a bug as a failing test first.

## Testing

`test/converter.test.mjs` (node:test + Playwright, a devDependency) serves the folder on a free port, opens it in Chromium in Asia/Taipei with service workers blocked and a fake clock, and answers the rate sources with `page.route` (no request leaves the machine). `test/sw.test.mjs` runs `sw.js` in node with stubbed `caches` / `fetch`.

```bash
npm install --ignore-scripts   # once; Playwright's Chromium must be installed (npx playwright install chromium)
npm test
```

## Design

- `localStorage`: `currency-converter-v1` holds `{ list, active, amount }` (the currencies in order, the row last typed in, its text); `currency-converter-rates` holds `{ rates, updated, next, src }` with `rates` per 1 USD; `currency-converter-rates-tried` the time of the last fetch attempt.
- The first currency in `list` is the home currency (default TWD): the small line under every other row is `unit X ≈ n home`, `unit` the first of 1 / 100 / 1000 / 10000 that gives at least 1.
- Rates are fetched from the browser: ExchangeRate-API's open access endpoint (`https://open.er-api.com/v6/latest/USD`, no key, updates once a day, attribution link required on the page, asks clients to fetch about once a day; too many requests get HTTP 429 for 20 minutes). When it fails, the fallback is fawazahmed0/exchange-api (`usd.min.json` on jsDelivr, then on `latest.currency-api.pages.dev`; lowercase codes, also crypto, which is filtered out because `Intl.DisplayNames` has no name for it). `update()` runs on open, when the page comes back, when the network returns and hourly, but only fetches once `Date.now()` passes the source's `next` (ExchangeRate-API's `time_next_update_unix`; the fallback has none, so 6 hours), and waits 15 minutes after a failed try; while `navigator.onLine` is false it doesn't try at all (a try would only fail and start that wait), so the `online` event fetches as soon as the network is back; the 檢查有沒有新匯率 button fetches at most once a minute. Older data never replaces newer, from either source (a stale jsDelivr cache can answer with yesterday's file).
- Amounts are typed as text with `inputmode="decimal"`; `parse()` accepts commas, full-width characters and simple arithmetic (`+ - × ÷ ( )`, a small recursive-descent parser, no `eval`): while typing, a trailing operator or `(` is left out and an open bracket counts as closed. Phone number pads have no `+` or `×`, so the focused row shows + − × ÷ ( ) keys (one `.ops` element moved into the focused row; `pointerdown` / `mousedown` are prevented so the input keeps focus). The keys are 44 px wide but may shrink (`flex: 0 1 44px`), so the six of them fit inside the card on a 320 px phone. A row typed as a sum shows `= result` on its small line; leaving the row (`render(true)`) replaces the sum with its result. Decimals follow `Intl.NumberFormat`'s currency digits (JPY / KRW none).
- `st.fee` (%, 0 = off, set under 我的幣別與刷卡手續費): when the row being typed in isn't the home currency, the home row's small line shows the amount plus that fee (Taiwan cards usually add about 1.5 % on foreign-currency charges).
- Amounts: currency signs ($ ¥ ￥ € £ ₩), letter codes (two or more letters: NT, US, USD, RMB…) and Chinese characters (元, 美元, 新台幣…) are dropped, so a pasted price converts; a single `x` stays as times. A last comma followed by one or two digits is a decimal comma (`€12,99`, `1.234,56`); other commas are thousands separators. A worked-out amount (a sum) rounds to the currency's decimals; a typed plain number stays as typed.
- Focusing a row selects all of it (again after a tick, because iPhone drops the first select()) and scrolls the + − × ÷ keys into view once the keyboard is up.
- The 檢查有沒有新匯率 button writes what it found in `#note`: newer rates, already the newest (with the next update time), couldn't fetch, or checked less than a minute ago.
- Look (Dec 2026, his pick 「A 夜空玻璃」, the same style as his 作品總覽 page): a deep-blue radial gradient, frosted-glass cards (`backdrop-filter`), the tool's own blue `#2f6fff` for the icon, `#8db0ff` for accents, system fonts only (no web font, so it stays offline-ready). Dark is the base CSS; a light version follows the system setting (`@media (prefers-color-scheme: light)` at the end of the `<style>`, like salary-meter; no switch on the page): the same glass cards and blue icon on a pale blue-grey gradient, dark text `#121a2b`, small text `#4a5870`, links and accents `#1a4fc9` (all at least 4.5:1, tested), a dark pill for 加入 where the dark version has a white one. Keep the dark look unchanged when touching the light one. `theme-color` is `#0b1220` in dark and `#e8eef8` in light (two `media` metas, dark first for browsers that ignore `media`); iOS status bar style stays `black` and the manifest colours `#0b1220` (neither can follow the setting). 我的幣別's remove button is ✕, not ×, so it doesn't look like the calculator's times key; like file-converter, buttons get a hover look only under `@media (hover: hover)` (a mouse), and the header's 清除金額 pill is 40 px tall like file-converter's `.ghost`.
- Computer layout (1024 px and wider, an `@media (min-width: 1024px)` block just before the light version): `.wrap` becomes a grid up to 1040 px, the header across, `#list` on the left, `.info` and `#setBox` stacked in a 22rem column beside it (grid placement only, the markup is the same); there `.info` is a glass card like `.card` (panel background, border, 24 px radius, 14 px / 18 px padding, .9rem text, the 匯率更新於 line in body colour and bold, a light-theme shadow from a combined `(min-width: 1024px) and (prefers-color-scheme: light)` rule), while on a phone it stays plain .82rem text. Below 1024 px the block doesn't apply, so the phone's one column is unchanged; keep phone rules unprefixed and wide-screen changes in that block (tested at 1280 and 390 px).
- Ideas borrowed (ideas only, no code) from other open-source converters, Dec 2026: the calculator from Oztechan/CCC and sal0max/currencies, the fee from sal0max/currencies. Looked at and left out: rate history charts (needs a history source with TWD), flag emoji (Windows shows two letters instead), location-based currency (GoogleChromeLabs/sample-currency-converter), several rate providers to pick from.
- The info block under the rows is `aria-live`: `renderInfo()` (called on every keystroke by `render()`) rewrites `#when` / `#src` only when what they say changes, so a screen reader doesn't read the rate date out again on each key.
- Screen readers: the + − × ÷ ( ) keys are named 加 / 減 / 乘 / 除 / 左括號 / 右括號, each row's input is described by its small line (`aria-describedby`), and after ↑ / ✕ in 我的幣別 (`renderMine` rebuilds the list) `refocus` puts the focus back on that row's button. A fee that isn't one (letters, negative, 100 % or more) counts as 0 and the field shows 0 on leaving it.
- Two copies open (the home-screen app and a browser tab, two windows): a `storage` event for `currency-converter-v1` reloads `st` (`loadSt()`) and rebuilds the rows with `render()` (not `render(true)`, which would save and echo it back), so a currency added in one isn't written away by a keystroke in the other; newer rates from the other copy are taken (the same never-older rule as a fetch), and its `-tried` time too, so the two don't both ask the source.
- The rates are mid-market rates, not a bank's buy / sell price; the page says so.

## Releasing

`sw.js` serves the app network-first with a 3-second fallback to the cache (same as salary-meter); it leaves the rate sources alone (they are cached in `localStorage`). Bump `CACHE` in `sw.js` when the cached files change. `activate` drops only caches named `currency-converter-…`: salary-meter and file-converter live on the same origin (kelvinlifu.github.io) and share its Cache Storage.
