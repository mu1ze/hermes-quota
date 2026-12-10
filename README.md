# Quota

A unified Hermes Desktop and gateway plugin that shows provider quotas, OAuth subscription limits, API-key credit balances, and Antigravity usage on a dedicated **Quota** page. Works on Hermes `v0.22.0` through `v1.0.0` (both the redesigned and classic shells, plus the `v1.0.0` browser Webapp).

## Install

Install this repository as a single unified package at `$HERMES_HOME/plugins/quota/` (default: `~/.hermes/plugins/quota/`):

```sh
git clone https://github.com/mu1ze/hermes-quota ~/.hermes/plugins/quota
hermes plugins enable quota
```

Then enable **Quota** in Desktop under **Capabilities → Plugins** (and click **Rescan** if the app was already open). Both halves ship opt-in: `hermes plugins enable quota` enables the gateway backend (`dashboard/plugin_api.py`), while the Desktop toggle enables the UI (`desktop/plugin.js`).

### Upgrading from an earlier manual install

If you previously copied `plugin.js` by hand into `~/.hermes/desktop-plugins/quota/`, **remove that old folder before upgrading**:

```sh
rm -rf ~/.hermes/desktop-plugins/quota
```

Hermes deliberately does not overwrite a manually installed `desktop-plugins/<id>/` copy with a unified package, so an old standalone copy will mask the upgrade. After removing it, run **Capabilities → Plugins → Rescan** (or restart Hermes Desktop) and check `hermes plugins doctor quota` if edits do not appear.

### Remote gateways or Desktop-only install

Unified auto-copying only applies to packages installed locally on the Desktop host. If Desktop connects to a remote gateway (or you want the UI without the gateway backend), copy `desktop/plugin.js` into `~/.hermes/desktop-plugins/quota/plugin.js` on the Desktop machine and use **⌘K → Reload desktop plugins** if needed. When the gateway backend is missing or disabled, the **Quota** page stays visible and shows built-in `model.options` and `billing.state` data while noting that API-key balances are unavailable.

This repository contains the Desktop frontend (`desktop/plugin.js`) and gateway backend (`plugin.yaml`, `dashboard/`) for API-key credit balances, OAuth subscription remaining quota (Anthropic session limits, OpenAI Codex session windows and credit balance, xAI SuperGrok weekly usage and prepaid balance), and Antigravity subscription quota. The built-in model and Nous billing RPCs do not require an additional adapter. Spend reporting still requires a compatible gateway endpoint; that adapter is not included. This plugin is not listed in the Hermes Marketplace.

Open **Quota** from the chats header (the gauge button left of **Mark all read** — it opens a quick popover extending left over the sidebar), the navigation rail (redesign), sidebar navigation (classic), the **Show quota and balances** command (`⌘K` / `Ctrl+K`), or the full **Quota** page.

## Data

Uses the supported `model.options` gateway RPC with `explicit_only: true`, `include_unconfigured: false`, `refresh: false`. It does not read auth files or copy tokens into the renderer. Shows connected providers for the current gateway profile, separate pooled accounts, provider-reported remaining percentages, reset times, and Nous plan gauges. No quota is inferred from session token totals. Unknown or expired allowances never become a fabricated full gauge.

Provider sections follow the model picker: a provider hidden or switched off in **Edit Models** (including an emptied picker) keeps no quota section, credit row, or Antigravity section. The picker's visibility set is desktop-local curation, read from the app's own stored `hermes.desktop.visible-models` value each time the popover draws; it is not a gateway setting.

The gateway warms subscription usage asynchronously and throttles provider reads for approximately two minutes. The plugin rereads once after opening (3.5 seconds); it does not poll when closed. Refresh rereads the gateway cache, not force-refreshing credentials or catalogs. Providers without an exposed quota endpoint are labeled unavailable.

## Opening speed

Sources render independently as they settle: model quota, native Nous billing, API credits and Antigravity no longer wait on a global completion barrier before displaying results. A two-minute, bounded in-memory snapshot cache is keyed by connection and profile; reopening paints its last known values synchronously while refreshing. Late values merge into the visible roster. Refresh failures keep prior successful values with an explicit warning. Pending sources are not labeled as failed.

No provider timeouts were shortened to hide information, and no closed-popup polling was added. This improves time to useful display, not the response time of an upstream provider. Slow first-time balances can still arrive later. The change is frontend-only and uses Desktop's existing hot reload, without a gateway restart.

`tests/quota-performance-test.mjs` exercises real Chromium with deliberately delayed 11-second fixture responses and checks first useful quota before those responses finish, synchronous cached reopening, and eventual merging. Its evidence is a browser fixture, not measured live-provider network performance.

## Antigravity on a connected gateway

Desktop calls `ctx.rest('/antigravity')`, i.e. the authenticated `/api/plugins/quota/antigravity` endpoint on the **selected gateway**, not an executable on the Desktop machine. The included gateway adapter runs the official `agy -p /usage` command (print mode, 20s turn limit) in a dedicated empty workspace under `$HERMES_HOME/cache/agy-quota/`, using the gateway's existing agy login. The Desktop plugin does not read Google OAuth files or receive credentials, and the adapter never handles tokens. No LLM prompt is used — `/usage` is a built-in agy slash command. If `agy` is not installed the endpoint reports `unavailable` and the Desktop hides the section.

The normalized records are `{pool, window, remainingPercent, resetAt}` plus response status and fetch timestamp. Percentages already mean **remaining**. The UI groups by the exact returned pool name, preserves every reported window separately, and labels a pool Exhausted when any unexpired reported window has exactly 0% remaining. It neither estimates token counts nor invents missing limits. Expired snapshots display Update needed instead of assuming a refill. Reset dates are formatted in the Desktop's local timezone. The Antigravity REST result is cached for 60 seconds; Refresh does not bypass that cache.

An Antigravity backend failure does not hide other provider quotas, and a provider-inventory failure does not hide a successful Antigravity result. No Antigravity endpoint on an unrelated gateway is required.

## API-key credit balances

The same popup fetches `ctx.rest('/credits')` on the selected gateway and displays normalized finite balances with explicit currency units. Money is not rendered as a percentage bar. USD and DIEM stay separate, as do account balances and API-key spending budgets; zero and negative reported balances are preserved. Multiple accounts can carry individual account labels.

The UI merges balance rows into matching provider sections and still works if the subscription inventory or Antigravity source fails. Billing permission requirements, unsupported provider APIs, and temporary errors receive distinct safe labels. Provider response bodies, keys and raw errors never belong in this UI. Credit results are gateway/profile-scoped and cached for 60 seconds, with their original acquisition time retained on cache hits.

Fixture tests verify rendering, not which providers are available on your gateway.

## Gateway adapter: API-key credit balances

`dashboard/plugin_api.py` (declared by `plugin.yaml` and `dashboard/manifest.json`) is the backend that serves `ctx.rest('/credits')` (mounted at `/api/plugins/quota/credits` on the selected gateway). It reports balances for every provider configured with an **API key** in the active profile — credential-pool entries with `auth_type: api_key` plus registry env-var keys — and remaining subscription quota for OAuth accounts (Anthropic, OpenAI Codex, xAI SuperGrok). The Desktop reads other subscription providers through `model.options` and native `billing.state`.

Supported balance APIs:

| Provider | Source | Reported |
|---|---|---|
| OpenRouter | `GET /api/v1/credits` + `GET /api/v1/key` | Account balance (credits − usage, USD) and per-key spending budget when the key has a limit |
| DeepSeek | `GET /user/balance` | Account balance per reported currency (CNY/USD) |
| Venice AI | `GET /api/v1/billing/balance` | DIEM and USD balances (requires a Venice **admin** key; inference keys get a billing-permission label) |
| OpenAI API | `GET /v1/dashboard/billing/credit_grants` | Prepaid credit balance (USD); postpaid organizations report unsupported |

Other API-key providers (Gemini/Google AI Studio, Anthropic, xAI, ...) have no public balance API for plain API keys and are labeled **No balance API available for this provider** — never a fabricated zero. Keys, raw provider bodies and raw errors never leave the adapter; only finite numbers, display labels and safe message codes. Results are cached ~55s per profile home with the original acquisition time retained. `/antigravity` serves the official agy CLI's subscription quota (see above).

### Anthropic OAuth session limits

The adapter also reports Claude session/weekly limits for Anthropic accounts connected via OAuth (`usage.windows`, or `usage.accounts` for several logins), merged into the same `/credits` response inventory. The core's read-only quota path never refreshes an expired OAuth token, which silently hides these gauges; the adapter refreshes through the credential pool's own locked, persisted rotation (`try_refresh_matching`) — single-use refresh grants are never spent uncommitted — then reads `api.anthropic.com/api/oauth/usage` via the core fetcher. API-key Anthropic credentials are skipped (the endpoint is OAuth-only).

### OpenAI Codex session windows and credit balance

Codex OAuth accounts (`openai-codex` credential pool) report their session usage windows (e.g. "5 hour") and any finite prepaid credit balance through the core's `fetch_account_usage` path. The adapter refreshes expiring tokens through the same locked pool rotation before reading. Unlimited credit plans produce no balance row; a missing or non-finite balance is omitted rather than shown as zero. Multiple Codex logins appear as separate accounts.

### xAI SuperGrok weekly usage and prepaid balance

SuperGrok OAuth accounts (`xai-oauth` credential pool) report their included weekly usage percentage and prepaid dollar balance from the Grok CLI billing endpoint (`cli-chat-proxy.grok.com/v1/billing?format=credits`). The adapter refreshes expiring tokens through the locked pool rotation, then reads the billing config. `creditUsagePercent` is the **used** fraction; the UI displays the remaining percentage. Prepaid balance is reported in integer cents and converted to USD. When the provider omits the usage percentage but the billing period is known, the adapter emits `usage_omitted` and the UI labels it "Included usage not reported by this provider" — never a fabricated 0% or 100% gauge. API-key xAI credentials are skipped (the billing endpoint is OAuth-only).

**Reload caveat:** with the default `plugins.isolation: in_process`, an already-mounted plugin keeps its imported module until the gateway restarts. After updating `plugin_api.py`, run `hermes gateway restart` from a shell outside the gateway (or wait for the next restart) before the new code serves requests.

Install on a headless/remote gateway machine (for local installs, see [Install](#install) above):

```sh
git clone https://github.com/mu1ze/hermes-quota ~/.hermes/plugins/quota
hermes plugins enable quota
```

The gateway hot-mounts the routes on the first request — no restart needed. Backend fixture tests (no live credentials or network):

```sh
<hermes-runtime-python> -m unittest discover -s gateway/tests -v
```

## Nous: same source as Settings → Billing

The popup calls the native, read-only `billing.state` gateway RPC used by Settings. It strips payment-method, card and organization identity fields before caching. The display uses the same server-formatted **Available credits**, **Included credits**, and **Purchased credits** as Settings, retaining reported zero purchases rather than mistaking them for zero total available credit. When only the raw balance is provided, a validated decimal balance is shown in USD. Legacy subscription percentages use `usage.plan_bar.pct_used` and renewal time; usage-window plans retain their separate `plan_usage.gauges`. The query is gateway/profile-scoped with a 30-second cache and no polling while closed. This readout does not require the custom credits backend to load.

## Dollar-spend fallback

Where account funds are available in a currency, they take precedence. Otherwise, the popup selects provider-reported spend over a Hermes-recorded estimate for that currency. Per-key spending budgets are not treated as wallet balances and do not suppress spend. Amounts carry their native currency, UTC month, source and acquisition time; spend never becomes a remaining-percentage bar.

The optional top-level `/credits` response `spend[]` contains provider aggregates, not repeated totals attached to every shared key. Estimates explicitly say **Hermes activity only; excludes other apps**, with a warning when recorded costs are incomplete. Missing/invalid amounts are unavailable, not zero. Billing-permission or export-setup requirements remain visible. Nous continues using native Settings Billing independently.

Backend provider access, cost-record coverage, and activation are separate verification gates. New code installed on an already-mounted gateway does not imply that its running handler reloaded. No new cloud billing resources or browser sessions should be configured implicitly.

## UI integration

Quota uses the supported Desktop Plugin SDK surfaces: a `/quota` page (`ROUTES_AREA`, full-height `h-full` root), a **Quota** navigation entry (`SIDEBAR_NAV_AREA`), and the **Show quota and balances** palette command (`PALETTE_AREA` → `host.navigate('/quota')`). It works in both the redesigned navigation rail and the classic sidebar without relying on DOM selectors or modifying app source. All styles, subscriptions, and timers are disposed on unload.

## Verification

The default view shows provider names, quotas, resets, and monetary amounts. Info and warning icons open keyboard-accessible details for scope, ownership, freshness, and missing data. The clock icon indicates a reset time, and the refresh control becomes a spinner while fetching.

The tests use synthetic fixtures rather than live credentials or billing. Browser artifacts are saved in `.test-artifacts/`. Gateway deployment material and local audit evidence are not part of this Desktop source repository.

```sh
npm ci
npx playwright install chromium
npm test
npm run test:browser
npm run test:performance
```
