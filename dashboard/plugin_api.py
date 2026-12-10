"""Quota gateway adapter — backend API routes mounted at /api/plugins/quota/.

Serves the Desktop ``hermes-quota`` plugin's ``ctx.rest('/credits')`` call:
normalized credit balances for every provider configured with an API key in
the active profile (credential pool entries with ``auth_type: api_key`` plus
registry env-var keys). OAuth/subscription providers are intentionally out of
scope here — the Desktop reads those through ``model.options`` and the native
``billing.state`` RPC.

Contract (consumed by the Desktop frontend):

    GET /credits -> {
      providers: [{slug, name, status, messageCode?, balances: [
          {remaining, currency, scope: "account"|"key", label?}]}],
      inventory: [{slug, name, authenticated: true}],
      spend: [],
      fetchedAt: ISO-8601
    }

Rules honored from the frontend README:
* Money is a finite number with an explicit currency (USD, CNY, EUR, DIEM...),
  never a percentage. Zero and negative balances are preserved.
* Account balances and per-key spending budgets are separate scopes.
* Keys, raw provider bodies and raw errors never leave this handler — only
  normalized numbers, display labels and safe message codes.
* Results are cached ~55s per profile home; cache hits keep the original
  ``fetchedAt`` so the UI can show acquisition time.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote

import httpx
from fastapi import APIRouter

log = logging.getLogger(__name__)

router = APIRouter()

_CACHE_TTL_SECONDS = 55.0
_REQUEST_TIMEOUT_SECONDS = 8.0
_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_cache_lock = asyncio.Lock()

# Slugs the core registry may not name (plugin-provided providers).
_EXTRA_NAMES = {
    "openrouter": "OpenRouter",
    "venice": "Venice AI",
    "venice-ai": "Venice AI",
}

# Providers with a known balance API. Everything else configured with an API
# key is reported as ``unsupported`` (the UI shows a safe, distinct label).
_FETCHERS = {"openrouter", "deepseek", "venice", "venice-ai", "openai-api", "openai"}


def _provider_name(slug: str) -> str:
    try:
        from hermes_cli.auth import PROVIDER_REGISTRY

        pconfig = PROVIDER_REGISTRY.get(slug)
        if pconfig is not None and getattr(pconfig, "name", None):
            return str(pconfig.name)
    except Exception:  # registry unavailable: fall back to static names
        pass
    return _EXTRA_NAMES.get(slug, slug.replace("-", " ").title())


def _finite(value: Any) -> Optional[float]:
    """Accept JSON numbers (and numeric strings providers sometimes send)."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        number = float(value)
    elif isinstance(value, str):
        try:
            number = float(value.strip())
        except ValueError:
            return None
    else:
        return None
    return number if math.isfinite(number) else None


def _api_key_credentials() -> list[dict[str, str]]:
    """Every usable API-key credential in the active profile, without exposing
    the key material outside this module. Pool entries win; registry env vars
    cover providers whose keys live only in ``.env``."""
    from hermes_cli.auth import PROVIDER_REGISTRY, read_credential_pool
    from hermes_cli.config import get_env_value_prefer_dotenv

    credentials: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    # Registry alias slugs (dashscope-token-plan, alibaba-cn, ...) share one
    # endpoint + key envs with their canonical provider; list each surface once
    # so a single configured key never renders as several duplicate rows.
    surfaces: dict[tuple[str, tuple[str, ...]], str] = {}

    def surface(slug: str):
        pconfig = PROVIDER_REGISTRY.get(slug)
        if pconfig is None:
            return None
        url = str(getattr(pconfig, "base_url", "") or getattr(pconfig, "inference_base_url", "") or "")
        url = url.strip().rstrip("/").lower()
        if not url:
            return None
        return url, tuple(getattr(pconfig, "api_key_env_vars", ()) or ())

    def add(slug: str, label: str, key: str) -> None:
        key = (key or "").strip()
        if not key or (slug, key) in seen:
            return
        ident = surface(slug)
        if ident is not None and ident in surfaces:
            return
        seen.add((slug, key))
        if ident is not None:
            surfaces[ident] = slug
        credentials.append({"slug": slug, "label": label or slug, "key": key})

    try:
        pool = read_credential_pool()
    except Exception:
        log.warning("quota: credential pool unreadable", exc_info=True)
        pool = {}
    for slug, entries in sorted(pool.items()):
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict) or entry.get("auth_type") != "api_key":
                continue
            key = entry.get("api_key") or entry.get("access_token") or ""
            source = str(entry.get("source") or "")
            if not key and source.startswith("env:"):
                key = get_env_value_prefer_dotenv(source[4:]) or ""
            add(slug, str(entry.get("label") or source or slug), key)

    # Registry env-var keys for providers absent from the pool.
    try:
        from hermes_cli.auth import PROVIDER_REGISTRY

        for slug, pconfig in PROVIDER_REGISTRY.items():
            if slug in {c["slug"] for c in credentials}:
                continue
            for env_var in getattr(pconfig, "api_key_env_vars", ()) or ():
                key = get_env_value_prefer_dotenv(env_var) or ""
                if key:
                    add(slug, env_var, key)
                    break
    except Exception:
        log.debug("quota: registry env scan skipped", exc_info=True)
    return credentials


class _BalanceFetchError(Exception):
    def __init__(self, message_code: str):
        super().__init__(message_code)
        self.message_code = message_code


def _classify_status(status_code: int) -> str:
    if status_code in (401, 403):
        return "permission_required"
    return "fetch_failed"


async def _get_json(client: httpx.AsyncClient, url: str, key: str) -> Any:
    response = await client.get(url, headers={"Authorization": f"Bearer {key}"})
    if response.status_code != 200:
        raise _BalanceFetchError(_classify_status(response.status_code))
    try:
        return response.json()
    except ValueError:
        raise _BalanceFetchError("fetch_failed")


async def _fetch_openrouter(client: httpx.AsyncClient, key: str) -> list[dict[str, Any]]:
    balances: list[dict[str, Any]] = []
    data = (await _get_json(client, "https://openrouter.ai/api/v1/credits", key)).get("data") or {}
    total_credits = _finite(data.get("total_credits"))
    if total_credits is None:
        raise _BalanceFetchError("fetch_failed")
    total_usage = _finite(data.get("total_usage")) or 0.0
    balances.append({"remaining": total_credits - total_usage, "currency": "USD", "scope": "account", "label": "Account balance"})
    # Per-key spending budget is a separate scope; unlimited keys report none.
    try:
        key_data = (await _get_json(client, "https://openrouter.ai/api/v1/key", key)).get("data") or {}
        limit_remaining = _finite(key_data.get("limit_remaining"))
        if limit_remaining is not None and _finite(key_data.get("limit")) is not None:
            balances.append({"remaining": limit_remaining, "currency": "USD", "scope": "key", "label": "API key budget"})
    except _BalanceFetchError:
        pass  # account balance already reported; a failed key read is not fatal
    return balances


async def _fetch_deepseek(client: httpx.AsyncClient, key: str) -> list[dict[str, Any]]:
    data = await _get_json(client, "https://api.deepseek.com/user/balance", key)
    balances: list[dict[str, Any]] = []
    for info in data.get("balance_infos") or []:
        remaining = _finite(info.get("total_balance"))
        currency = str(info.get("currency") or "").upper()
        if remaining is not None and len(currency) == 3 and currency.isalpha():
            balances.append({"remaining": remaining, "currency": currency, "scope": "account", "label": "Account balance"})
    if not balances:
        raise _BalanceFetchError("fetch_failed")
    return balances


async def _fetch_venice(client: httpx.AsyncClient, key: str) -> list[dict[str, Any]]:
    # Requires a Venice ADMIN key; inference keys 401 -> permission_required.
    data = await _get_json(client, "https://api.venice.ai/api/v1/billing/balance", key)
    raw = data.get("balances") or {}
    balances: list[dict[str, Any]] = []
    diem = _finite(raw.get("diem"))
    if diem is not None:
        balances.append({"remaining": diem, "currency": "DIEM", "scope": "account", "label": "DIEM balance"})
    usd = _finite(raw.get("usd"))
    if usd is not None:
        balances.append({"remaining": usd, "currency": "USD", "scope": "account", "label": "USD balance"})
    if not balances:
        raise _BalanceFetchError("fetch_failed")
    return balances


async def _fetch_openai(client: httpx.AsyncClient, key: str) -> list[dict[str, Any]]:
    # Legacy credit-grants endpoint: still served for prepaid accounts, 404 on
    # postpaid organizations (their spend needs the admin-key Costs API).
    try:
        data = await _get_json(client, "https://api.openai.com/v1/dashboard/billing/credit_grants", key)
    except _BalanceFetchError as exc:
        if exc.message_code == "fetch_failed":
            raise _BalanceFetchError("unsupported")
        raise
    granted = _finite(data.get("total_granted"))
    used = _finite(data.get("total_used")) or 0.0
    if granted is None:
        raise _BalanceFetchError("unsupported")
    return [{"remaining": granted - used, "currency": "USD", "scope": "account", "label": "Account balance"}]


_FETCH_IMPL = {
    "openrouter": _fetch_openrouter,
    "deepseek": _fetch_deepseek,
    "venice": _fetch_venice,
    "venice-ai": _fetch_venice,
    "openai-api": _fetch_openai,
    "openai": _fetch_openai,
}


async def _fetch_record(client: httpx.AsyncClient, credential: dict[str, str]) -> dict[str, Any]:
    slug = credential["slug"]
    record: dict[str, Any] = {"slug": slug, "name": _provider_name(slug), "balances": []}
    fetch = _FETCH_IMPL.get(slug)
    if fetch is None:
        record.update(status="unsupported", messageCode="unsupported")
        return record
    try:
        record["balances"] = await fetch(client, credential["key"])
        record["status"] = "ok"
    except _BalanceFetchError as exc:
        record.update(status="error", messageCode=exc.message_code)
    except (httpx.HTTPError, asyncio.TimeoutError):
        record.update(status="error", messageCode="fetch_failed")
    except Exception:
        # Never leak provider bodies or internal errors into the UI payload.
        log.warning("quota: balance fetch failed for %s", slug, exc_info=True)
        record.update(status="error", messageCode="fetch_failed")
    return record


async def _build_payload() -> dict[str, Any]:
    credentials = await asyncio.to_thread(_api_key_credentials)
    async with httpx.AsyncClient(timeout=_REQUEST_TIMEOUT_SECONDS) as client:
        records = await asyncio.gather(*(_fetch_record(client, c) for c in credentials))
    # One record per credential; the Desktop groups them under the provider
    # and labels each account when a provider has several keys.
    for record, credential in zip(records, credentials):
        if len([r for r in records if r["slug"] == record["slug"]]) > 1:
            record["name"] = credential["label"]
    inventory = [
        {"slug": slug, "name": _provider_name(slug), "authenticated": True}
        for slug in sorted({r["slug"] for r in records})
    ]
    # OAuth session/credit reads refresh an expiring token through the pool's
    # own locked rotation, then report provider-stated remaining. A missing
    # percent is never filled in.
    records = list(records)
    await asyncio.to_thread(_attach_subscription_usage, inventory, records)
    return {
        "providers": records,
        "inventory": inventory,
        "spend": [],
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
    }


def _parse_xai_billing(payload: Any) -> Optional[dict[str, Any]]:
    """SuperGrok billing body. ``creditUsagePercent`` is used, not remaining.
    Prepaid ``val`` is integer cents. A missing percent never becomes a window."""
    if not isinstance(payload, dict):
        return None
    config = payload.get("config")
    if not isinstance(config, dict):
        return None
    period = config.get("currentPeriod") if isinstance(config.get("currentPeriod"), dict) else config.get("current_period")
    period = period if isinstance(period, dict) else {}
    period_type = str(period.get("type") or "")
    raw_percent = config.get("creditUsagePercent") if "creditUsagePercent" in config else config.get("credit_usage_percent")
    percent = _finite(raw_percent)
    windows: list[dict[str, Any]] = []
    if percent is not None and 0.0 <= percent <= 100.0:
        label = "Weekly" if period_type.endswith("WEEKLY") else "Usage"
        window: dict[str, Any] = {"label": label, "used_percent": percent, "scope": "account"}
        reset = period.get("end")
        if isinstance(reset, str) and reset.strip():
            window["resets_at"] = reset.strip()
        windows.append(window)
    balances: list[dict[str, Any]] = []
    prepaid = config.get("prepaidBalance") if isinstance(config.get("prepaidBalance"), dict) else config.get("prepaid_balance")
    if isinstance(prepaid, dict):
        cents = prepaid.get("val")
        amount = None
        if isinstance(cents, str) and cents.strip().lstrip("-").isdigit():
            amount = int(cents.strip()) / 100.0
        elif isinstance(cents, int) and not isinstance(cents, bool):
            amount = cents / 100.0
        if amount is not None:
            balances.append({"remaining": amount, "currency": "USD", "scope": "account", "label": "Prepaid balance"})
    plan = payload.get("subscription_tier") or payload.get("subscriptionTier")
    parsed: dict[str, Any] = {"windows": windows, "balances": balances}
    if isinstance(plan, str) and plan.strip():
        parsed["plan"] = plan.strip()
    percent_field = "creditUsagePercent" in config or "credit_usage_percent" in config
    period_known = period_type.endswith("WEEKLY") or period_type.endswith("MONTHLY")
    bounds = [period.get(key) for key in ("start", "end")]
    has_bound = any(isinstance(bound, str) and bound.strip() for bound in bounds)
    if not windows and not percent_field and period_known and has_bound:
        parsed["messageCode"] = "usage_omitted"
    return parsed


def _usage_wire_windows(snapshot: Any) -> list[dict[str, Any]]:
    windows: list[dict[str, Any]] = []
    for w in getattr(snapshot, "windows", ()) or ():
        if w.used_percent is None:
            continue
        windows.append({
            "label": w.label,
            "used_percent": float(w.used_percent),
            "resets_at": w.reset_at.isoformat() if w.reset_at else None,
            "scope": w.scope,
        })
    return windows


def _anthropic_usage_from(entries: list[Any], refresh: Any, fetch: Any, is_expiring: Any) -> Optional[dict[str, Any]]:
    """Pure core of the Anthropic usage read: ``refresh(entry)`` must be the
    pool's own persisted rotation (single-use refresh tokens), ``fetch(token)``
    the usage snapshot. Injectable for fixture tests."""
    accounts: list[dict[str, Any]] = []
    for entry in entries:
        if getattr(entry, "auth_type", None) != "oauth":
            continue
        token = (getattr(entry, "access_token", None) or "").strip()
        if not token:
            continue
        try:
            if is_expiring(entry):
                refreshed = refresh(entry)
                if refreshed is None:
                    continue
                entry = refreshed
                token = (getattr(entry, "access_token", None) or "").strip()
                if not token:
                    continue
            snapshot = fetch(token)
        except Exception:
            log.warning("quota: Anthropic usage read failed", exc_info=True)
            continue
        windows = _usage_wire_windows(snapshot) if snapshot is not None else []
        if windows:
            accounts.append({"label": getattr(entry, "label", None) or "Claude account", "state": "ok", "windows": windows})
    if not accounts:
        return None
    inventory: dict[str, Any] = {"slug": "anthropic", "name": _provider_name("anthropic"), "authenticated": True}
    if len(accounts) == 1:
        inventory["usage"] = {"windows": accounts[0]["windows"]}
    else:
        inventory["usage"] = {"accounts": accounts}
    return inventory


def _anthropic_usage_inventory() -> Optional[dict[str, Any]]:
    try:
        from agent.credential_pool import load_pool
        from agent.credential_pool_plugin import plugin_row_is_expiring
        from agent.account_usage import fetch_account_usage
    except Exception:
        return None
    try:
        pool = load_pool("anthropic")
        entries, _pending = pool._available_entries(clear_expired=False, refresh=False)
    except Exception:
        log.debug("quota: anthropic pool unreadable", exc_info=True)
        return None

    def refresh(entry: Any) -> Any:
        # Public, locked, force-refresh of exactly this entry; commits the
        # rotated token pair so no single-use grant is spent uncommitted.
        return pool.try_refresh_matching(credential_id=entry.id)

    def fetch(token: str) -> Any:
        return fetch_account_usage("anthropic", **{"api_key": token})
    return _anthropic_usage_from(entries, refresh, fetch, plugin_row_is_expiring)


def _read_oauth_results(entries: list[Any], refresh: Any, fetch: Any, is_expiring: Any) -> list[tuple[Any, Any]]:
    """Refresh an expiring OAuth row through the caller's locked rotation, then fetch.
    API-key rows are skipped. A failed row is dropped, never turned into a full gauge."""
    results: list[tuple[Any, Any]] = []
    for entry in entries:
        if getattr(entry, "auth_type", None) != "oauth":
            continue
        token = (getattr(entry, "access_token", None) or "").strip()
        if not token:
            continue
        try:
            if is_expiring(entry):
                refreshed = refresh(entry)
                if refreshed is None:
                    continue
                entry = refreshed
                token = (getattr(entry, "access_token", None) or "").strip()
                if not token:
                    continue
            results.append((entry, fetch(token)))
        except Exception:
            log.warning("quota: oauth usage read failed", exc_info=True)
    return results


def _pack_subscription_report(slug: str, accounts: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not accounts:
        return None
    inventory: dict[str, Any] = {"slug": slug, "name": _provider_name(slug), "authenticated": True}
    plans = [account["plan"] for account in accounts if account.get("plan")]
    if plans and len(set(plans)) == 1:
        inventory["plan_usage"] = {"plan": plans[0]}
    if len(accounts) == 1:
        account = accounts[0]
        if account["windows"]:
            inventory["usage"] = {"windows": account["windows"]}
        elif account.get("omitted"):
            inventory["reasonCode"] = "usage_omitted"
    else:
        wired = []
        for account in accounts:
            if account["windows"]:
                wired.append({"label": account["label"], "state": "ok", "windows": account["windows"]})
            elif account.get("omitted"):
                wired.append({"label": account["label"], "state": "omitted", "windows": []})
        if wired:
            inventory["usage"] = {"accounts": wired}
    providers = []
    labeled = len([account for account in accounts if account["balances"]]) > 1
    for account in accounts:
        if not account["balances"]:
            continue
        providers.append({
            "slug": slug,
            "name": account["label"] if labeled else _provider_name(slug),
            "status": "ok",
            "balances": account["balances"],
        })
    if "usage" not in inventory and "reasonCode" not in inventory and not providers:
        return None
    return {"inventory": inventory, "providers": providers}


def _xai_usage_from(entries: list[Any], refresh: Any, fetch: Any, is_expiring: Any) -> Optional[dict[str, Any]]:
    accounts: list[dict[str, Any]] = []
    for entry, payload in _read_oauth_results(entries, refresh, fetch, is_expiring):
        parsed = _parse_xai_billing(payload)
        if not parsed:
            continue
        if not parsed["windows"] and not parsed["balances"] and parsed.get("messageCode") != "usage_omitted":
            continue
        accounts.append({
            "label": getattr(entry, "label", None) or "SuperGrok",
            "windows": parsed["windows"],
            "balances": parsed["balances"],
            "plan": parsed.get("plan"),
            "omitted": parsed.get("messageCode") == "usage_omitted",
        })
    return _pack_subscription_report("xai-oauth", accounts)


def _codex_credit_balances(snapshot: Any) -> list[dict[str, Any]]:
    raw = getattr(snapshot, "raw", None)
    credits = raw.get("credits") if isinstance(raw, dict) else None
    if not isinstance(credits, dict) or not credits.get("has_credits") or credits.get("unlimited"):
        return []
    remaining = _finite(credits.get("balance"))
    if remaining is None:
        return []
    return [{"remaining": remaining, "currency": "USD", "scope": "account", "label": "Credit balance"}]


def _codex_usage_from(entries: list[Any], refresh: Any, fetch: Any, is_expiring: Any) -> Optional[dict[str, Any]]:
    accounts: list[dict[str, Any]] = []
    for entry, snapshot in _read_oauth_results(entries, refresh, fetch, is_expiring):
        if snapshot is None:
            continue
        windows = _usage_wire_windows(snapshot)
        balances = _codex_credit_balances(snapshot)
        plan = getattr(snapshot, "plan", None)
        if not windows and not balances:
            continue
        accounts.append({
            "label": getattr(entry, "label", None) or "Codex",
            "windows": windows,
            "balances": balances,
            "plan": plan.strip() if isinstance(plan, str) and plan.strip() else None,
            "omitted": False,
        })
    return _pack_subscription_report("openai-codex", accounts)


_XAI_BILLING_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits"


def _fetch_xai_billing(token: str) -> Any:
    response = httpx.get(
        _XAI_BILLING_URL,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "x-grok-client-mode": "cli",
            "x-grok-client-version": "1.0.4",
        },
        timeout=_REQUEST_TIMEOUT_SECONDS,
    )
    if response.status_code != 200:
        raise _BalanceFetchError(_classify_status(response.status_code))
    try:
        return response.json()
    except ValueError:
        raise _BalanceFetchError("fetch_failed")


def _xai_entry_is_expiring(entry: Any) -> bool:
    try:
        from agent.credential_pool_plugin import plugin_row_is_expiring
        if plugin_row_is_expiring(entry):
            return True
    except Exception:
        pass
    token = getattr(entry, "access_token", None) or ""
    try:
        from hermes_cli.auth_xai import _xai_access_token_is_expiring, _xai_proactive_refresh_skew_seconds
        return _xai_access_token_is_expiring(token, _xai_proactive_refresh_skew_seconds(token))
    except Exception:
        return False


def _xai_usage_inventory() -> Optional[dict[str, Any]]:
    try:
        from agent.credential_pool import load_pool
    except Exception:
        return None
    try:
        pool = load_pool("xai-oauth")
        entries, _pending = pool._available_entries(clear_expired=False, refresh=False)
    except Exception:
        log.debug("quota: xai pool unreadable", exc_info=True)
        return None

    def refresh(entry: Any) -> Any:
        return pool.try_refresh_matching(credential_id=entry.id)

    return _xai_usage_from(entries, refresh, _fetch_xai_billing, _xai_entry_is_expiring)


def _codex_usage_inventory() -> Optional[dict[str, Any]]:
    try:
        from agent.credential_pool import load_pool
        from agent.credential_pool_plugin import plugin_row_is_expiring
        from agent.account_usage import fetch_account_usage
    except Exception:
        return None
    try:
        pool = load_pool("openai-codex")
        entries, _pending = pool._available_entries(clear_expired=False, refresh=False)
    except Exception:
        log.debug("quota: codex pool unreadable", exc_info=True)
        return None

    def refresh(entry: Any) -> Any:
        return pool.try_refresh_matching(credential_id=entry.id)

    def fetch(token: str) -> Any:
        return fetch_account_usage("openai-codex", api_key=token)

    return _codex_usage_from(entries, refresh, fetch, plugin_row_is_expiring)


# --- Alibaba Cloud Token Plan -------------------------------------------------
# The sk-sp- inference key cannot read remaining credits: Alibaba exposes them
# only through the Bailian console gateway (a browser sign-in session, stored
# by `bl auth login --console` in ~/.bailian/config.json) or the AK/SK-signed
# OpenAPI. Reuse the CLI console credential when present; otherwise report an
# actionable sign-in state instead of a silent "unsupported".
_TOKEN_PLAN_USAGE_API = "zeldaHttp.apikeyMgr." + "/tokenplan/personal/api/v2/usage"
_TOKEN_PLAN_SLUGS = ("alibaba-token-plan", "alibaba-token-plan-cn")
_CONSOLE_GATEWAYS = {
    "international": ("https://bailian-singapore-cs.alibabacloud.com", "IntlBroadScopeAspnGateway"),
    "domestic": ("https://modelstudio-cs.console.aliyun.com", "BroadScopeAspnGateway"),
}
_WINDOW_ADJECTIVES = {"Hour": "Hourly", "Day": "Daily", "Week": "Weekly", "Month": "Monthly"}
_WINDOW_ORDER = {"Hour": 0, "Day": 1, "Week": 2, "Month": 3}


def _token_plan_window_key(key: str) -> Optional[tuple[int, str, str]]:
    """Split ``per<N><Unit><Percentage|ResetTime>`` without regex escapes."""
    if not key.startswith("per"):
        return None
    for kind in ("Percentage", "ResetTime"):
        if not key.endswith(kind):
            continue
        middle = key[3:-len(kind)]
        for unit in ("Hour", "Day", "Week", "Month"):
            if middle.endswith(unit) and middle[:-len(unit)].isdigit():
                return int(middle[:-len(unit)]), unit, kind
    return None


def _bailian_console_credential() -> Optional[dict[str, str]]:
    directory = os.environ.get("BAILIAN_CONFIG_DIR") or str(Path.home() / ".bailian")
    try:
        data = json.loads((Path(directory) / "config.json").read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    token = data.get("access_token")
    if not isinstance(token, str) or not token.strip():
        return None
    return {
        "token": token.strip(),
        "region": str(data.get("console_region") or ""),
        "site": str(data.get("console_site") or ""),
    }


def _parse_token_plan_usage(payload: Any) -> Optional[list[dict[str, Any]]]:
    # The console gateway nests the business payload several envelopes deep
    # (data.DataV2.data.data); locate the quota fields instead of pinning depth.
    queue = [payload]
    seen: set[int] = set()
    target: Optional[dict[str, Any]] = None
    while queue and len(seen) < 200:
        node = queue.pop(0)
        if id(node) in seen:
            continue
        seen.add(id(node))
        if isinstance(node, dict):
            if any(k.endswith("Percentage") and _token_plan_window_key(k) for k in node):
                target = node
                break
            queue.extend(v for v in node.values() if isinstance(v, (dict, list)))
        elif isinstance(node, list):
            queue.extend(v for v in node if isinstance(v, (dict, list)))
    if target is None:
        return None
    groups: dict[tuple[int, str], dict[str, Any]] = {}
    for key, value in target.items():
        parsed = _token_plan_window_key(key)
        if parsed:
            count, unit, kind = parsed
            groups.setdefault((count, unit), {})[kind] = value
    windows: list[dict[str, Any]] = []
    for (count, unit), fields in sorted(groups.items(), key=lambda kv: (_WINDOW_ORDER[kv[0][1]], kv[0][0])):
        used = _finite(fields.get("Percentage"))
        if used is None:
            continue
        reset = _finite(fields.get("ResetTime"))
        resets_at = None
        if reset is not None and reset > 0 and abs(reset) < 8640000000000000:
            resets_at = datetime.fromtimestamp(reset / 1000, tz=timezone.utc).isoformat()
        adjective = _WINDOW_ADJECTIVES[unit]
        label = f"{adjective} quota" if count == 1 else f"{count}-{unit.lower()} quota"
        windows.append({"label": label, "used_percent": used, "resets_at": resets_at, "scope": "account"})
    return windows or None


def _token_plan_usage_from(credential: Optional[dict[str, str]], fetch: Any) -> dict[str, Any]:
    if not credential:
        return {"windows": [], "messageCode": "console_signin_required"}
    host, action = _CONSOLE_GATEWAYS.get(
        credential.get("site") or "international", _CONSOLE_GATEWAYS["international"])
    region = credential.get("region") or (
        "cn-beijing" if credential.get("site") == "domestic" else "ap-southeast-1")
    params = json.dumps({"Api": _TOKEN_PLAN_USAGE_API, "V": "1.0", "Data": {
        "cornerstoneParam": {"protocol": "V2", "console": "ONE_CONSOLE", "productCode": "p_efm",
                             "switchUserType": 3, "consoleSite": "BAILIAN_ALIYUN"}}})
    url = f"{host}/cli/api.json?action={action}&product=sfm_bailian&api={quote(_TOKEN_PLAN_USAGE_API, safe='')}"
    try:
        payload = fetch(url, {"params": params, "region": region}, credential["token"])
    except Exception:
        log.warning("quota: token plan usage fetch failed", exc_info=True)
        return {"windows": [], "messageCode": "fetch_failed"}
    windows = _parse_token_plan_usage(payload)
    if windows is not None:
        return {"windows": windows, "messageCode": None}
    code = "console_signin_required" if "NotLogined" in json.dumps(payload, default=str) else "fetch_failed"
    return {"windows": [], "messageCode": code}


def _token_plan_usage_sync(slug: str) -> dict[str, Any]:
    credential = _bailian_console_credential()
    if credential is not None:
        credential["site"] = "domestic" if slug.endswith("-cn") else "international"
        if not credential.get("region"):
            credential["region"] = "cn-beijing" if credential["site"] == "domestic" else "ap-southeast-1"

    def fetch(url: str, form: dict[str, str], token: str) -> Any:
        with httpx.Client(timeout=_REQUEST_TIMEOUT_SECONDS) as client:
            response = client.post(url, data=form, headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/x-www-form-urlencoded",
                "Accept": "*/*",
            })
            response.raise_for_status()
            return response.json()

    return _token_plan_usage_from(credential, fetch)


def _attach_subscription_usage(inventory: list[dict[str, Any]], records: list[dict[str, Any]]) -> None:
    anthropic = _anthropic_usage_inventory()
    if anthropic is not None:
        inventory.append(anthropic)
    for report_fn in (_codex_usage_inventory, _xai_usage_inventory):
        report = report_fn()
        if not report:
            continue
        if report.get("inventory"):
            inventory.append(report["inventory"])
        records.extend(report.get("providers") or [])
    # Token Plan rows already exist as API-key records; enrich them in place so
    # the console-gateway quota never spawns a second row for the same key.
    for slug in _TOKEN_PLAN_SLUGS:
        if not any(r["slug"] == slug for r in records):
            continue
        report = _token_plan_usage_sync(slug)
        entry = next((i for i in inventory if i.get("slug") == slug), None)
        if entry is None:
            entry = {"slug": slug, "name": _provider_name(slug), "authenticated": True}
            inventory.append(entry)
        if report["windows"]:
            entry["usage"] = {"windows": report["windows"]}
            entry.pop("reasonCode", None)
        else:
            entry["reasonCode"] = report["messageCode"]
        for record in records:
            if record["slug"] != slug:
                continue
            if report["windows"]:
                record["status"] = "ok"
                record.pop("messageCode", None)
            else:
                record["messageCode"] = report["messageCode"]


@router.get("/credits")
async def credits() -> dict[str, Any]:
    try:
        from hermes_constants import get_hermes_home

        home = str(get_hermes_home())
    except Exception:
        home = "default"
    async with _cache_lock:
        cached = _cache.get(home)
        if cached and time.monotonic() - cached[0] < _CACHE_TTL_SECONDS:
            return cached[1]
        payload = await _build_payload()
        _cache[home] = (time.monotonic(), payload)
        return payload


def _agy_binary() -> Optional[str]:
    import shutil

    found = shutil.which("agy")
    if found:
        return found
    from pathlib import Path

    candidate = Path.home() / ".local" / "bin" / "agy"
    return str(candidate) if candidate.is_file() else None


def _parse_agy_usage(text: str) -> list[dict[str, Any]]:
    """`agy -p /usage` prints TSV rows: pool, window label, remaining%, reset ISO.
    Only fully valid rows become windows; anything else is dropped, never guessed."""
    import re

    windows: list[dict[str, Any]] = []
    for line in (text or "").splitlines():
        parts = line.split("\t")
        if len(parts) != 4:
            continue
        pool, window, percent, reset_at = (p.strip() for p in parts)
        match = re.fullmatch(r"(\d+(?:\.\d+)?)%", percent)
        if not pool or not window or not match:
            continue
        remaining = float(match.group(1))
        if not 0.0 <= remaining <= 100.0:
            continue
        try:
            reset_dt = datetime.fromisoformat(reset_at.replace("Z", "+00:00"))
        except ValueError:
            continue
        if reset_dt.tzinfo is None:
            reset_dt = reset_dt.replace(tzinfo=timezone.utc)
        # agy emits the Unix epoch (1970-01-01T00:00:00Z) when a pool's rolling window has not started yet.
        normalized_reset: Optional[str] = None if reset_dt.timestamp() == 0 else reset_at
        windows.append({"pool": pool, "window": window, "remainingPercent": remaining, "resetAt": normalized_reset})
    return windows


def _agy_result_from(returncode: Optional[int], stdout: str) -> dict[str, Any]:
    if returncode != 0:
        return {"status": "error", "windows": [], "fetchedAt": datetime.now(timezone.utc).isoformat()}
    windows = _parse_agy_usage(stdout)
    if not windows:
        return {"status": "error", "windows": [], "fetchedAt": datetime.now(timezone.utc).isoformat()}
    return {"status": "ok", "windows": windows, "fetchedAt": datetime.now(timezone.utc).isoformat()}


def _agy_usage_sync() -> dict[str, Any]:
    import subprocess
    from pathlib import Path

    binary = _agy_binary()
    if binary is None:
        return {"status": "unavailable", "windows": []}
    # A dedicated empty workspace: agy must not pick up a project's agent rules
    # files, and the quota read must not write into any real project.
    try:
        from hermes_constants import get_hermes_home

        workdir = Path(get_hermes_home()) / "cache" / "agy-quota"
    except Exception:
        workdir = Path.home() / ".hermes" / "cache" / "agy-quota"
    workdir.mkdir(parents=True, exist_ok=True)
    try:
        completed = subprocess.run(
            [binary, "-p", "/usage", "--print-timeout", "20s"],
            cwd=str(workdir), capture_output=True, text=True, timeout=22,
        )
    except (subprocess.TimeoutExpired, OSError):
        return {"status": "error", "windows": [], "fetchedAt": datetime.now(timezone.utc).isoformat()}
    return _agy_result_from(completed.returncode, completed.stdout)


@router.get("/antigravity")
async def antigravity() -> dict[str, Any]:
    """Antigravity subscription quota via the official agy CLI's existing login.
    No Google OAuth files are read and no credentials are handled here."""
    try:
        from hermes_constants import get_hermes_home

        home = str(get_hermes_home())
    except Exception:
        home = "default"
    key = f"{home}:antigravity"
    async with _cache_lock:
        cached = _cache.get(key)
        if cached and time.monotonic() - cached[0] < _CACHE_TTL_SECONDS:
            return cached[1]
        payload = await asyncio.to_thread(_agy_usage_sync)
        if payload.get("status") == "ok":
            _cache[key] = (time.monotonic(), payload)
        return payload


@router.get("/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "service": "quota"}
