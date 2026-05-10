from __future__ import annotations

import asyncio
import base64
import csv
import io
import json
import math
import os
import re
import statistics
import time
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from html import unescape
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

APP_NAME = "JackGPT Market Desk"
VERSION = "1.0.0"
DEFAULT_MODEL = os.getenv("OLLAMA_MODEL", "gpt-oss:latest")
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://ollama:11434").rstrip("/")
MARKET_TIMEOUT_SECONDS = float(os.getenv("MARKET_TIMEOUT_SECONDS", "6"))
AI_TIMEOUT_SECONDS = max(float(os.getenv("AI_TIMEOUT_SECONDS", "35")), 20.0)
QUOTE_CACHE_SECONDS = int(os.getenv("QUOTE_CACHE_SECONDS", "60"))
SEC_CACHE_SECONDS = int(os.getenv("SEC_CACHE_SECONDS", "21600"))
REQUESTS_PER_MINUTE = int(os.getenv("REQUESTS_PER_MINUTE", "45"))
CHAT_MAX_CHARS = int(os.getenv("CHAT_MAX_CHARS", "700"))
SEARCH_BASE_URL = os.getenv("SEARCH_BASE_URL", "http://metasearch:8080").rstrip("/")
SEARCH_TIMEOUT_SECONDS = float(os.getenv("SEARCH_TIMEOUT_SECONDS", "8"))
SEARCH_MAX_RESULTS = max(1, min(8, int(os.getenv("SEARCH_MAX_RESULTS", "5"))))
SEARCH_CACHE_SECONDS = int(os.getenv("SEARCH_CACHE_SECONDS", "300"))
BLOCKED_SEARCH_DOMAINS = {"perplexity.ai", "reddit.com", "x.com", "twitter.com", "youtube.com"}
HOST_FETCH_BRIDGE_DIR = Path(os.getenv("HOST_FETCH_BRIDGE_DIR", "/app/host-bridge"))
HOST_FETCH_MODE = os.getenv("HOST_FETCH_MODE", "auto").lower()
HOST_FETCH_POLL_SECONDS = float(os.getenv("HOST_FETCH_POLL_SECONDS", "0.08"))
HOST_FETCH_ALLOWED_HOSTS = {
    "stooq.com",
    "query1.finance.yahoo.com",
    "www.sec.gov",
    "data.sec.gov",
    "feeds.finance.yahoo.com",
    "html.duckduckgo.com",
}
MINECRAFT_HOST = os.getenv("MINECRAFT_HOST", "minecraft-paper")
MINECRAFT_PORT = int(os.getenv("MINECRAFT_PORT", "25565"))
MINECRAFT_PUBLIC_ADDRESS = os.getenv("MINECRAFT_PUBLIC_ADDRESS", "mc.jackgpt.org")
MINECRAFT_TIMEOUT_SECONDS = float(os.getenv("MINECRAFT_TIMEOUT_SECONDS", "5"))

TICKER_PATTERN = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,11}$")
HTTP_HEADERS = {
    "user-agent": "JackGPT Market Desk/1.0 (+https://market.jackgpt.org)",
    "accept": "application/json,text/csv,text/plain,*/*",
}
SEC_HEADERS = {
    "user-agent": "JackGPT Market Desk research@jackgpt.org",
    "accept": "application/json",
}
YAHOO_HEADERS = {
    **HTTP_HEADERS,
    "accept": "application/json,text/plain,*/*",
}


def host_fetch_bridge_ready() -> bool:
    return (HOST_FETCH_BRIDGE_DIR / "requests").exists() and (HOST_FETCH_BRIDGE_DIR / "responses").exists()


def public_fetch_allowed(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.scheme == "https" and (parsed.hostname or "").lower() in HOST_FETCH_ALLOWED_HOSTS


async def fetch_via_host_bridge(
    request: httpx.Request,
    timeout: float,
) -> httpx.Response:
    if not public_fetch_allowed(str(request.url)):
        raise httpx.ConnectError("Host fetch bridge blocked non-allowlisted URL.", request=request)

    request_id = uuid.uuid4().hex
    requests_dir = HOST_FETCH_BRIDGE_DIR / "requests"
    responses_dir = HOST_FETCH_BRIDGE_DIR / "responses"
    request_path = requests_dir / f"{request_id}.json"
    request_tmp = requests_dir / f"{request_id}.tmp"
    response_path = responses_dir / f"{request_id}.json"
    deadline = time.monotonic() + max(timeout, 2.0) + 4.0
    payload = {
        "id": request_id,
        "method": request.method,
        "url": str(request.url),
        "headers": {
            key.decode("latin-1"): value.decode("latin-1")
            for key, value in request.headers.raw
            if key.decode("latin-1").lower() in {"user-agent", "accept"}
        },
        "timeout": timeout,
    }

    def write_request() -> None:
        requests_dir.mkdir(parents=True, exist_ok=True)
        responses_dir.mkdir(parents=True, exist_ok=True)
        request_tmp.write_text(json.dumps(payload), encoding="utf-8")
        request_tmp.replace(request_path)

    await asyncio.to_thread(write_request)

    try:
        while time.monotonic() < deadline:
            if response_path.exists():
                response_payload = await asyncio.to_thread(response_path.read_text, encoding="utf-8")
                await asyncio.to_thread(response_path.unlink, missing_ok=True)
                data = json.loads(response_payload)
                if data.get("error"):
                    raise httpx.ConnectError(str(data["error"]), request=request)
                body = base64.b64decode(data.get("body_b64") or "")
                return httpx.Response(
                    int(data.get("status_code") or 502),
                    headers=data.get("headers") or {},
                    content=body,
                    request=request,
                )
            await asyncio.sleep(HOST_FETCH_POLL_SECONDS)
    finally:
        if request_path.exists():
            await asyncio.to_thread(request_path.unlink, missing_ok=True)
        if request_tmp.exists():
            await asyncio.to_thread(request_tmp.unlink, missing_ok=True)

    raise httpx.ReadTimeout("Host fetch bridge timed out.", request=request)


async def public_get(client: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
    params = kwargs.pop("params", None)
    headers = kwargs.pop("headers", None)
    request = client.build_request("GET", url, params=params, headers=headers)
    timeout = float(kwargs.pop("timeout", MARKET_TIMEOUT_SECONDS))
    prefer_bridge = HOST_FETCH_MODE in {"bridge", "prefer", "host"} and host_fetch_bridge_ready()

    if prefer_bridge:
        return await fetch_via_host_bridge(request, timeout)

    try:
        return await client.get(str(request.url), headers=headers, timeout=timeout, follow_redirects=True)
    except (httpx.ConnectError, httpx.ConnectTimeout, httpx.ReadTimeout, httpx.NetworkError):
        if host_fetch_bridge_ready():
            return await fetch_via_host_bridge(request, timeout)
        raise


def strip_html(value: str) -> str:
    value = re.sub(r"<script.*?</script>|<style.*?</style>", " ", value, flags=re.IGNORECASE | re.DOTALL)
    value = re.sub(r"<[^>]+>", " ", value)
    return " ".join(unescape(value).split())


def normalize_duckduckgo_href(href: str) -> str:
    href = unescape(href or "").strip()
    if href.startswith("//"):
        href = f"https:{href}"
    parsed = urlparse(href)
    if parsed.netloc.endswith("duckduckgo.com") and parsed.path.startswith("/l/"):
        target = parse_qs(parsed.query).get("uddg", [""])[0]
        if target:
            return target
    return href


def parse_duckduckgo_html(payload: str, max_results: int) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    chunks = payload.split('class="result results_links')
    for chunk in chunks[1:]:
        title_match = re.search(r'class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', chunk, re.DOTALL)
        if not title_match:
            continue
        url = normalize_duckduckgo_href(title_match.group(1))
        parsed = urlparse(url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            continue
        display_host = parsed.netloc.lower().removeprefix("www.")
        if display_host in BLOCKED_SEARCH_DOMAINS:
            continue

        title = strip_html(title_match.group(2))
        snippet_match = re.search(r'class="result__snippet"[^>]*>(.*?)</a>', chunk, re.DOTALL)
        snippet = strip_html(snippet_match.group(1)) if snippet_match else ""
        if not title or not url:
            continue

        results.append(
            {
                "title": title[:220],
                "url": url,
                "content": snippet[:700],
                "engine": "duckduckgo-host-bridge",
                "category": "general",
                "template": "default.html",
                "parsed_url": [parsed.scheme, parsed.netloc, parsed.path, "", parsed.query, ""],
            }
        )
        if len(results) >= max_results:
            break
    return results


async def duckduckgo_host_bridge_search(query: str, max_results: int) -> tuple[list[dict[str, Any]], str | None]:
    query = clean_search_text(query, 180)
    if not query:
        return [], "empty-query"
    cache_key = f"duckduckgo:{query}:{max_results}"
    cached = _search_cache.get(cache_key)
    if cached and time.monotonic() - cached[0] < SEARCH_CACHE_SECONDS:
        return cached[1]["results"], None

    try:
        async with httpx.AsyncClient() as client:
            response = await public_get(
                client,
                "https://html.duckduckgo.com/html/",
                params={"q": query},
                headers={
                    "user-agent": "Mozilla/5.0 JackGPT Search Bridge (+https://jackgpt.org)",
                    "accept": "text/html,application/xhtml+xml,*/*",
                },
                timeout=max(SEARCH_TIMEOUT_SECONDS, 10),
            )
            response.raise_for_status()
        results = parse_duckduckgo_html(response.text, max_results)
        if results:
            _search_cache[cache_key] = (time.monotonic(), {"results": results})
        return results, None
    except Exception as error:
        return [], type(error).__name__


app = FastAPI(title=APP_NAME, version=VERSION)
app.add_middleware(GZipMiddleware, minimum_size=700)

_quote_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_brief_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_history_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_sec_profile_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_fundamental_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_sec_ticker_cache: tuple[float, dict[str, dict[str, Any]]] | None = None
_search_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_news_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_rate_buckets: dict[str, list[float]] = {}

PROFILE_FALLBACKS: dict[str, dict[str, str]] = {
    "AAPL": {
        "name": "Apple Inc.",
        "sector": "Technology",
        "industry": "Consumer Electronics",
        "overview": "Apple designs consumer devices, software, and services across iPhone, Mac, iPad, wearables, and a growing services ecosystem.",
    },
    "MSFT": {
        "name": "Microsoft Corporation",
        "sector": "Technology",
        "industry": "Software Infrastructure",
        "overview": "Microsoft sells enterprise software, cloud infrastructure, productivity tools, gaming products, and AI-enabled platform services.",
    },
    "NVDA": {
        "name": "NVIDIA Corporation",
        "sector": "Technology",
        "industry": "Semiconductors",
        "overview": "NVIDIA develops GPUs, accelerated computing platforms, and AI infrastructure used across data centers, gaming, visualization, and automotive markets.",
    },
    "CVS": {
        "name": "CVS Health Corporation",
        "sector": "Healthcare",
        "industry": "Healthcare Plans",
        "overview": "CVS Health combines retail pharmacy, insurance, care delivery, and pharmacy-benefit management in a large US healthcare platform.",
    },
    "MCK": {
        "name": "McKesson Corporation",
        "sector": "Healthcare",
        "industry": "Medical Distribution",
        "overview": "McKesson distributes pharmaceuticals and healthcare products while providing technology and services to medical providers and pharmacies.",
    },
    "WM": {
        "name": "Waste Management, Inc.",
        "sector": "Industrials",
        "industry": "Waste Management",
        "overview": "Waste Management provides collection, recycling, disposal, and environmental services through a broad North American asset network.",
    },
    "GOOGL": {
        "name": "Alphabet Inc.",
        "sector": "Communication Services",
        "industry": "Internet Content and Information",
        "overview": "Alphabet operates Google Search, YouTube, cloud services, advertising platforms, Android, and long-horizon technology bets.",
    },
    "AMZN": {
        "name": "Amazon.com, Inc.",
        "sector": "Consumer Cyclical",
        "industry": "Internet Retail",
        "overview": "Amazon operates global e-commerce, logistics, marketplace, advertising, subscription, and cloud infrastructure businesses.",
    },
    "TSLA": {
        "name": "Tesla, Inc.",
        "sector": "Consumer Cyclical",
        "industry": "Auto Manufacturers",
        "overview": "Tesla designs electric vehicles, energy storage systems, charging infrastructure, software features, and manufacturing platforms.",
    },
    "JPM": {
        "name": "JPMorgan Chase & Co.",
        "sector": "Financial Services",
        "industry": "Banks - Diversified",
        "overview": "JPMorgan Chase is a diversified financial institution spanning consumer banking, investment banking, asset management, and markets.",
    },
    "BRK.B": {
        "name": "Berkshire Hathaway Inc.",
        "sector": "Financial Services",
        "industry": "Insurance - Diversified",
        "overview": "Berkshire Hathaway is a diversified holding company with major insurance, railroad, energy, manufacturing, retail, and investment operations.",
    },
    "BRK-B": {
        "name": "Berkshire Hathaway Inc.",
        "sector": "Financial Services",
        "industry": "Insurance - Diversified",
        "overview": "Berkshire Hathaway is a diversified holding company with major insurance, railroad, energy, manufacturing, retail, and investment operations.",
    },
    "SPY": {
        "name": "SPDR S&P 500 ETF Trust",
        "sector": "ETF",
        "industry": "Large-Cap US Equity",
        "overview": "SPY is an exchange-traded fund designed to track the S&P 500 index as a broad proxy for large-cap US equities.",
    },
}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalize_ticker(raw: str) -> str:
    ticker = raw.strip().upper().replace("/", ".")
    if not TICKER_PATTERN.fullmatch(ticker):
        raise HTTPException(
            status_code=400,
            detail="Ticker must be 1-12 characters and may only contain letters, numbers, dots, or hyphens.",
        )
    return ticker


def public_client_ip(request: Request) -> str:
    forwarded = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


@app.middleware("http")
async def rate_limit_public_reads(request: Request, call_next):
    if request.url.path.startswith(("/api/analyze", "/api/chat", "/api/news")):
        key = public_client_ip(request)
        now = time.monotonic()
        bucket = [stamp for stamp in _rate_buckets.get(key, []) if now - stamp < 60]
        if len(bucket) >= REQUESTS_PER_MINUTE:
            return JSONResponse(
                status_code=429,
                content={
                    "detail": "Rate limit reached. Please wait a moment before running another market brief.",
                    "retryAfterSeconds": 60,
                },
            )
        bucket.append(now)
        _rate_buckets[key] = bucket
    return await call_next(request)


def to_float(value: Any) -> float | None:
    if value is None:
        return None
    try:
        text = str(value).replace(",", "").replace("%", "").strip()
        if not text or text.upper() in {"N/D", "NA", "N/A", "NONE", "NULL"}:
            return None
        return float(text)
    except (TypeError, ValueError):
        return None


def to_int(value: Any) -> int | None:
    numeric = to_float(value)
    return int(numeric) if numeric is not None else None


def parse_date(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def duration_days(row: dict[str, Any]) -> int | None:
    start = parse_date(row.get("start"))
    end = parse_date(row.get("end"))
    if not start or not end:
        return None
    return max(0, (end - start).days)


def compact_date_label(stamp: int) -> str:
    date = datetime.fromtimestamp(stamp, timezone.utc)
    return date.strftime("%b %-d") if os.name != "nt" else date.strftime("%b %#d")


def latest_by_date(items: list[dict[str, Any]], date_key: str = "end") -> dict[str, Any] | None:
    cleaned = [item for item in items if item.get("val") is not None]
    if not cleaned:
        return None
    return sorted(
        cleaned,
        key=lambda item: (item.get(date_key) or "", item.get("filed") or ""),
        reverse=True,
    )[0]


def unique_ordered(values: list[str]) -> list[str]:
    seen: set[str] = set()
    output: list[str] = []
    for value in values:
        if value and value not in seen:
            seen.add(value)
            output.append(value)
    return output


def stooq_symbol_candidates(ticker: str) -> list[str]:
    raw = ticker.lower()
    base_variants = [raw]
    if "." in raw:
        base_variants.insert(0, raw.replace(".", "-"))
    if "-" in raw:
        base_variants.append(raw.replace("-", "."))

    candidates: list[str] = []
    for variant in unique_ordered(base_variants):
        parts = variant.split(".")
        has_exchange_suffix = len(parts) > 1 and len(parts[-1]) > 1
        if "." not in variant or not has_exchange_suffix:
            candidates.append(f"{variant}.us")
        candidates.append(variant)
    return unique_ordered(candidates)


def yahoo_symbol(ticker: str) -> str:
    return ticker.upper().replace(".", "-")


def profile_for_ticker(ticker: str) -> dict[str, str]:
    return (
        PROFILE_FALLBACKS.get(ticker)
        or PROFILE_FALLBACKS.get(ticker.replace(".", "-"))
        or PROFILE_FALLBACKS.get(ticker.replace("-", "."))
        or {}
    )


def sector_from_sec(owner_org: str | None, sic: str | None) -> str | None:
    if owner_org:
        clean = re.sub(r"^\d+\s*", "", owner_org).strip()
        if clean:
            return clean.replace("Trade & Services", "Consumer / Services")

    code = to_int(sic)
    if code is None:
        return None
    if 100 <= code < 1500:
        return "Materials / Energy"
    if 1500 <= code < 1800:
        return "Industrials"
    if 2000 <= code < 4000:
        return "Consumer / Industrials"
    if 4000 <= code < 5000:
        return "Industrials"
    if 5000 <= code < 6000:
        return "Consumer / Services"
    if 6000 <= code < 6800:
        return "Financial Services"
    if 7000 <= code < 9000:
        return "Technology / Services"
    if 9000 <= code < 10000:
        return "Public Administration"
    return None


def fact_rows(facts: dict[str, Any], taxonomy: str, tag: str, units: list[str]) -> list[dict[str, Any]]:
    tag_data = facts.get(taxonomy, {}).get(tag, {})
    unit_map = tag_data.get("units", {})
    rows: list[dict[str, Any]] = []
    for unit in units:
        for row in unit_map.get(unit, []):
            if row.get("val") is not None:
                rows.append({**row, "unit": unit, "tag": tag, "label": tag_data.get("label", tag)})
    return rows


def latest_instant_fact(
    facts: dict[str, Any],
    taxonomy: str,
    tags: list[str],
    units: list[str],
) -> dict[str, Any] | None:
    rows: list[dict[str, Any]] = []
    for tag in tags:
        rows.extend(fact_rows(facts, taxonomy, tag, units))
    rows = [
        row
        for row in rows
        if row.get("form") in {"10-K", "10-Q", "20-F", "40-F"}
        and row.get("end")
        and "start" not in row
    ]
    return latest_by_date(rows)


def latest_duration_fact(
    facts: dict[str, Any],
    taxonomy: str,
    tags: list[str],
    units: list[str],
    annual: bool = True,
) -> dict[str, Any] | None:
    rows: list[dict[str, Any]] = []
    for tag in tags:
        rows.extend(fact_rows(facts, taxonomy, tag, units))
    rows = [
        row
        for row in rows
        if row.get("form") in {"10-K", "10-Q", "20-F", "40-F"}
        and row.get("end")
        and row.get("start")
    ]
    if annual:
        annual_rows = [
            row
            for row in rows
            if row.get("fp") == "FY" or (duration_days(row) is not None and 300 <= duration_days(row) <= 390)
        ]
        if annual_rows:
            rows = annual_rows
    return latest_by_date(rows)


def fact_value(row: dict[str, Any] | None) -> float | int | None:
    return row.get("val") if row else None


def financial_item(label: str, row: dict[str, Any] | None) -> dict[str, Any]:
    return {
        "label": label,
        "value": fact_value(row),
        "periodEnd": row.get("end") if row else None,
        "fiscalYear": row.get("fy") if row else None,
        "form": row.get("form") if row else None,
        "filed": row.get("filed") if row else None,
        "sourceTag": row.get("tag") if row else None,
    }


def build_financials(facts_payload: dict[str, Any]) -> dict[str, Any]:
    facts = facts_payload.get("facts", {})
    assets = latest_instant_fact(facts, "us-gaap", ["Assets"], ["USD"])
    liabilities = latest_instant_fact(facts, "us-gaap", ["Liabilities"], ["USD"])
    equity = latest_instant_fact(
        facts,
        "us-gaap",
        ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
        ["USD"],
    )
    cash = latest_instant_fact(
        facts,
        "us-gaap",
        ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
        ["USD"],
    )
    debt = latest_instant_fact(
        facts,
        "us-gaap",
        [
            "LongTermDebtAndFinanceLeaseObligationsCurrentAndNoncurrent",
            "LongTermDebtAndFinanceLeaseObligations",
            "LongTermDebt",
            "LongTermDebtCurrent",
        ],
        ["USD"],
    )
    revenue = latest_duration_fact(
        facts,
        "us-gaap",
        ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"],
        ["USD"],
    )
    gross_profit = latest_duration_fact(facts, "us-gaap", ["GrossProfit"], ["USD"])
    operating_income = latest_duration_fact(facts, "us-gaap", ["OperatingIncomeLoss"], ["USD"])
    net_income = latest_duration_fact(facts, "us-gaap", ["NetIncomeLoss"], ["USD"])
    operating_cash_flow = latest_duration_fact(
        facts,
        "us-gaap",
        ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
        ["USD"],
    )
    capex = latest_duration_fact(
        facts,
        "us-gaap",
        [
            "PaymentsToAcquireProductiveAssets",
            "PaymentsToAcquirePropertyPlantAndEquipment",
            "PaymentsToAcquirePropertyAndEquipment",
        ],
        ["USD"],
    )
    shares = latest_instant_fact(facts, "dei", ["EntityCommonStockSharesOutstanding"], ["shares"])

    free_cash_flow = None
    if fact_value(operating_cash_flow) is not None and fact_value(capex) is not None:
        free_cash_flow = fact_value(operating_cash_flow) - abs(fact_value(capex))

    revenue_value = fact_value(revenue)
    net_income_value = fact_value(net_income)
    margin = (
        net_income_value / revenue_value
        if isinstance(revenue_value, (int, float)) and revenue_value and isinstance(net_income_value, (int, float))
        else None
    )

    return {
        "balanceSheet": [
            financial_item("Cash and equivalents", cash),
            financial_item("Total assets", assets),
            financial_item("Total liabilities", liabilities),
            financial_item("Shareholders' equity", equity),
            financial_item("Debt", debt),
        ],
        "incomeStatement": [
            financial_item("Revenue", revenue),
            financial_item("Gross profit", gross_profit),
            financial_item("Operating income", operating_income),
            financial_item("Net income", net_income),
        ],
        "cashFlow": [
            financial_item("Operating cash flow", operating_cash_flow),
            financial_item("Capital expenditure", capex),
            {
                "label": "Free cash flow",
                "value": free_cash_flow,
                "periodEnd": operating_cash_flow.get("end") if operating_cash_flow else None,
                "fiscalYear": operating_cash_flow.get("fy") if operating_cash_flow else None,
                "form": operating_cash_flow.get("form") if operating_cash_flow else None,
                "filed": operating_cash_flow.get("filed") if operating_cash_flow else None,
                "sourceTag": "Operating cash flow minus capital expenditure",
            },
        ],
        "sharesOutstanding": fact_value(shares),
        "latestFilingDate": max(
            [item.get("filed") for item in [assets, revenue, net_income, operating_cash_flow, shares] if item and item.get("filed")]
            or [None]
        ),
        "netMargin": margin,
        "source": "SEC companyfacts",
    }


def latest_timeseries_value(result: dict[str, Any], series_name: str) -> float | None:
    values = result.get(series_name) or []
    if not values:
        return None
    cleaned = [
        item
        for item in values
        if item.get("reportedValue", {}).get("raw") is not None
    ]
    if not cleaned:
        return None
    latest = sorted(cleaned, key=lambda item: item.get("asOfDate") or "", reverse=True)[0]
    return to_float(latest.get("reportedValue", {}).get("raw"))


def daily_returns(points: list[dict[str, Any]]) -> dict[str, float]:
    returns: dict[str, float] = {}
    previous: float | None = None
    for point in points:
        close = point.get("close")
        date = point.get("date")
        if isinstance(close, (int, float)) and previous:
            returns[str(date)] = (close - previous) / previous
        if isinstance(close, (int, float)):
            previous = close
    return returns


def calculate_beta(stock_points: list[dict[str, Any]], spy_points: list[dict[str, Any]]) -> float | None:
    stock_returns = daily_returns(stock_points)
    spy_returns = daily_returns(spy_points)
    shared = sorted(set(stock_returns) & set(spy_returns))
    if len(shared) < 30:
        return None
    stock_values = [stock_returns[date] for date in shared]
    spy_values = [spy_returns[date] for date in shared]
    spy_variance = statistics.pvariance(spy_values)
    if spy_variance == 0:
        return None
    covariance = sum(
        (stock - statistics.mean(stock_values)) * (spy - statistics.mean(spy_values))
        for stock, spy in zip(stock_values, spy_values)
    ) / len(shared)
    return covariance / spy_variance


def return_from_points(points: list[dict[str, Any]], lookback: int) -> float | None:
    clean = [point for point in points if isinstance(point.get("close"), (int, float))]
    if len(clean) < 2:
        return None
    start = clean[-min(lookback, len(clean))]["close"]
    end = clean[-1]["close"]
    if not start:
        return None
    return (end - start) / start


def annualized_volatility(points: list[dict[str, Any]]) -> float | None:
    returns = list(daily_returns(points).values())
    if len(returns) < 20:
        return None
    return statistics.stdev(returns) * math.sqrt(252)


def moving_average(points: list[dict[str, Any]], window: int, index: int) -> float | None:
    if index + 1 < window:
        return None
    window_points = points[index + 1 - window : index + 1]
    closes = [point.get("close") for point in window_points if isinstance(point.get("close"), (int, float))]
    if len(closes) != window:
        return None
    return sum(closes) / len(closes)


def enrich_chart_points(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    enriched = []
    for index, point in enumerate(points):
        enriched.append(
            {
                **point,
                "ma20": moving_average(points, 20, index),
                "ma50": moving_average(points, 50, index),
            }
        )
    return enriched


async def fetch_stooq_quote(client: httpx.AsyncClient, ticker: str) -> dict[str, Any]:
    url = "https://stooq.com/q/l/"
    row: dict[str, Any] | None = None
    symbol = ""
    errors: list[str] = []

    for candidate in stooq_symbol_candidates(ticker):
        response = await public_get(
            client,
            url,
            params={"s": candidate, "f": "sd2t2ohlcv", "h": "", "e": "csv"},
            headers=HTTP_HEADERS,
            timeout=MARKET_TIMEOUT_SECONDS,
        )
        response.raise_for_status()

        rows = list(csv.DictReader(io.StringIO(response.text)))
        if not rows:
            errors.append(f"{candidate}: no rows")
            continue

        candidate_row = rows[0]
        if to_float(candidate_row.get("Close")) is None:
            errors.append(f"{candidate}: no quote")
            continue

        row = candidate_row
        symbol = candidate
        break

    if row is None:
        raise ValueError(f"No public delayed quote is available for {ticker}. Tried {', '.join(errors)}.")

    close = to_float(row.get("Close"))

    open_price = to_float(row.get("Open"))
    high = to_float(row.get("High"))
    low = to_float(row.get("Low"))
    volume = to_int(row.get("Volume"))
    change = close - open_price if open_price else None
    change_percent = (change / open_price * 100) if change is not None and open_price else None

    profile = profile_for_ticker(ticker)
    company_name = profile.get("name") or ticker
    session_points = [
        {"label": "Open", "value": open_price},
        {"label": "Low", "value": low},
        {"label": "Last", "value": close},
        {"label": "High", "value": high},
    ]
    session_points = [point for point in session_points if point["value"] is not None]

    return {
        "ticker": ticker,
        "companyName": company_name,
        "currency": "USD",
        "price": close,
        "change": change,
        "changePercent": change_percent,
        "changeBasis": "session open from Stooq delayed quote",
        "open": open_price,
        "dayHigh": high,
        "dayLow": low,
        "volume": volume,
        "marketCap": None,
        "sector": profile.get("sector"),
        "industry": profile.get("industry"),
        "fiftyTwoWeekHigh": None,
        "fiftyTwoWeekLow": None,
        "beta": None,
        "peRatio": None,
        "dividendYield": None,
        "businessOverview": profile.get("overview"),
        "chartPoints": [],
        "sessionPoints": session_points,
        "source": f"Stooq delayed quote CSV ({symbol.upper()})",
        "sourceStatus": "online",
        "sourceNote": "Live quote fields are sourced from Stooq's free delayed CSV feed. Enrichment fields are shown only when available.",
        "lastUpdated": f"{row.get('Date', '')} {row.get('Time', '')}".strip() or utc_now(),
    }


async def fetch_yahoo_chart(client: httpx.AsyncClient, ticker: str, range_value: str = "1y") -> dict[str, Any]:
    cached = _history_cache.get(f"{ticker}:{range_value}")
    if cached and time.monotonic() - cached[0] < QUOTE_CACHE_SECONDS * 5:
        return cached[1]

    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{yahoo_symbol(ticker)}"
    response = await public_get(
        client,
        url,
        params={"range": range_value, "interval": "1d", "events": "div"},
        headers=YAHOO_HEADERS,
        timeout=MARKET_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    payload = response.json()
    result = (payload.get("chart", {}).get("result") or [None])[0]
    if not result:
        raise ValueError("Yahoo chart payload did not include result data.")

    meta = result.get("meta", {})
    quote_data = ((result.get("indicators") or {}).get("quote") or [{}])[0]
    adjclose_data = ((result.get("indicators") or {}).get("adjclose") or [{}])[0]
    timestamps = result.get("timestamp") or []
    opens = quote_data.get("open") or []
    highs = quote_data.get("high") or []
    lows = quote_data.get("low") or []
    closes = quote_data.get("close") or []
    volumes = quote_data.get("volume") or []
    adjcloses = adjclose_data.get("adjclose") or []
    chart_points: list[dict[str, Any]] = []
    for index, stamp in enumerate(timestamps):
        close = to_float(closes[index] if index < len(closes) else None)
        if close is None:
            continue
        date = datetime.fromtimestamp(stamp, timezone.utc).date().isoformat()
        chart_points.append(
            {
                "date": date,
                "label": compact_date_label(stamp),
                "open": to_float(opens[index] if index < len(opens) else None),
                "high": to_float(highs[index] if index < len(highs) else None),
                "low": to_float(lows[index] if index < len(lows) else None),
                "close": close,
                "value": close,
                "volume": to_int(volumes[index] if index < len(volumes) else None),
                "adjClose": to_float(adjcloses[index] if index < len(adjcloses) else None),
            }
        )

    chart_points = enrich_chart_points(chart_points)
    dividends = []
    dividend_events = (result.get("events") or {}).get("dividends") or {}
    for item in dividend_events.values():
        amount = to_float(item.get("amount"))
        date_stamp = to_int(item.get("date"))
        if amount is not None and date_stamp:
            dividends.append(
                {
                    "date": datetime.fromtimestamp(date_stamp, timezone.utc).date().isoformat(),
                    "amount": amount,
                }
            )

    payload = {
        "companyName": meta.get("longName") or meta.get("shortName"),
        "currency": meta.get("currency"),
        "price": to_float(meta.get("regularMarketPrice")),
        "fiftyTwoWeekHigh": to_float(meta.get("fiftyTwoWeekHigh")),
        "fiftyTwoWeekLow": to_float(meta.get("fiftyTwoWeekLow")),
        "dayHigh": to_float(meta.get("regularMarketDayHigh")),
        "dayLow": to_float(meta.get("regularMarketDayLow")),
        "volume": to_int(meta.get("regularMarketVolume")),
        "exchange": meta.get("fullExchangeName") or meta.get("exchangeName"),
        "previousClose": to_float(meta.get("chartPreviousClose")),
        "chartPoints": chart_points,
        "dividends": sorted(dividends, key=lambda item: item["date"], reverse=True),
        "sourceNote": "Chart, range, volume, and dividend events loaded from Yahoo Finance's public chart endpoint.",
    }
    _history_cache[f"{ticker}:{range_value}"] = (time.monotonic(), payload)
    return payload


async def fetch_yahoo_fundamentals(client: httpx.AsyncClient, ticker: str) -> dict[str, Any]:
    cached = _fundamental_cache.get(ticker)
    if cached and time.monotonic() - cached[0] < SEC_CACHE_SECONDS:
        return cached[1]

    period2 = int(time.time()) + 86400
    period1 = period2 - 4 * 365 * 86400
    types = ["trailingPeRatio", "trailingEps", "marketCap"]
    url = f"https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{yahoo_symbol(ticker)}"
    response = await public_get(
        client,
        url,
        params={"symbol": yahoo_symbol(ticker), "type": ",".join(types), "period1": period1, "period2": period2},
        headers=YAHOO_HEADERS,
        timeout=MARKET_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    payload = response.json()
    output: dict[str, Any] = {"source": "Yahoo Finance fundamentals time-series"}
    for result in payload.get("timeseries", {}).get("result", []):
        result_types = result.get("meta", {}).get("type") or []
        for series_type in result_types:
            if series_type == "trailingPeRatio":
                output["peRatio"] = latest_timeseries_value(result, "trailingPeRatio")
            elif series_type == "trailingEps":
                output["epsTtm"] = latest_timeseries_value(result, "trailingEps")
            elif series_type == "marketCap":
                output["marketCap"] = latest_timeseries_value(result, "marketCap")

    _fundamental_cache[ticker] = (time.monotonic(), output)
    return output


async def fetch_sec_ticker_map(client: httpx.AsyncClient) -> dict[str, dict[str, Any]]:
    global _sec_ticker_cache
    if _sec_ticker_cache and time.monotonic() - _sec_ticker_cache[0] < SEC_CACHE_SECONDS:
        return _sec_ticker_cache[1]

    response = await public_get(
        client,
        "https://www.sec.gov/files/company_tickers.json",
        headers=SEC_HEADERS,
        timeout=MARKET_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    payload = response.json()
    ticker_map: dict[str, dict[str, Any]] = {}
    for item in payload.values():
        ticker = str(item.get("ticker") or "").upper()
        if not ticker:
            continue
        normalized = ticker.replace("-", ".")
        record = {"ticker": normalized, "secTicker": ticker, "cik": int(item["cik_str"]), "title": item.get("title")}
        ticker_map[ticker] = record
        ticker_map[normalized] = record
    _sec_ticker_cache = (time.monotonic(), ticker_map)
    return ticker_map


async def fetch_sec_profile(client: httpx.AsyncClient, ticker: str) -> dict[str, Any]:
    cached = _sec_profile_cache.get(ticker)
    if cached and time.monotonic() - cached[0] < SEC_CACHE_SECONDS:
        return cached[1]

    ticker_map = await fetch_sec_ticker_map(client)
    record = ticker_map.get(ticker) or ticker_map.get(ticker.replace(".", "-")) or ticker_map.get(ticker.replace("-", "."))
    if not record:
        return {"sourceStatus": "unavailable", "message": "SEC ticker mapping did not include this symbol."}

    cik = f"{record['cik']:010d}"
    submissions_url = f"https://data.sec.gov/submissions/CIK{cik}.json"
    facts_url = f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json"
    submissions_response, facts_response = await asyncio.gather(
        public_get(client, submissions_url, headers=SEC_HEADERS, timeout=MARKET_TIMEOUT_SECONDS),
        public_get(client, facts_url, headers=SEC_HEADERS, timeout=MARKET_TIMEOUT_SECONDS),
    )
    submissions_response.raise_for_status()
    facts_response.raise_for_status()
    submissions = submissions_response.json()
    facts = facts_response.json()
    financials = build_financials(facts)
    profile = {
        "cik": record["cik"],
        "companyName": submissions.get("name") or facts.get("entityName") or record.get("title"),
        "sector": sector_from_sec(submissions.get("ownerOrg"), submissions.get("sic")),
        "industry": submissions.get("sicDescription"),
        "sic": submissions.get("sic"),
        "exchange": (submissions.get("exchanges") or [None])[0],
        "entityType": submissions.get("entityType"),
        "financials": financials,
        "sharesOutstanding": financials.get("sharesOutstanding"),
        "latestFilingDate": financials.get("latestFilingDate"),
        "source": "SEC submissions and companyfacts",
        "sourceStatus": "online",
    }
    _sec_profile_cache[ticker] = (time.monotonic(), profile)
    return profile


def build_technicals(chart_points: list[dict[str, Any]], spy_points: list[dict[str, Any]], dividends: list[dict[str, Any]], price: float | None) -> dict[str, Any]:
    clean = [point for point in chart_points if isinstance(point.get("close"), (int, float))]
    volumes = [point.get("volume") for point in clean if isinstance(point.get("volume"), int)]
    beta = 1.0 if clean and clean[-1].get("date") and len(spy_points) and clean == spy_points else calculate_beta(clean, spy_points)
    trailing_dividends = sum(item.get("amount", 0) for item in dividends if item.get("amount") is not None)
    dividend_yield = trailing_dividends / price if price and trailing_dividends else None
    return {
        "oneMonthReturn": return_from_points(clean, 22),
        "threeMonthReturn": return_from_points(clean, 66),
        "sixMonthReturn": return_from_points(clean, 132),
        "oneYearReturn": return_from_points(clean, 252),
        "volatility": annualized_volatility(clean),
        "averageVolume": int(sum(volumes[-30:]) / min(30, len(volumes))) if volumes else None,
        "beta": beta,
        "trailingDividends": trailing_dividends or None,
        "dividendYield": dividend_yield,
        "ma20": clean[-1].get("ma20") if clean else None,
        "ma50": clean[-1].get("ma50") if clean else None,
    }


def first_number(*values: Any) -> float | int | None:
    for value in values:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return value
    return None


def previous_trading_close(chart_points: list[dict[str, Any]]) -> float | None:
    closes = [point.get("close") for point in chart_points if isinstance(point.get("close"), (int, float))]
    if len(closes) >= 2:
        return float(closes[-2])
    return None


def analyst_lens_for_quote(quote: dict[str, Any]) -> dict[str, Any]:
    pe = quote.get("peRatio")
    beta = quote.get("beta")
    one_month = quote.get("technicals", {}).get("oneMonthReturn")
    three_month = quote.get("technicals", {}).get("threeMonthReturn")
    one_year = quote.get("technicals", {}).get("oneYearReturn")
    volatility = quote.get("technicals", {}).get("volatility")
    market_cap = quote.get("marketCap")
    assets = next(
        (item.get("value") for item in quote.get("financials", {}).get("balanceSheet", []) if item.get("label") == "Total assets"),
        None,
    )
    liabilities = next(
        (item.get("value") for item in quote.get("financials", {}).get("balanceSheet", []) if item.get("label") == "Total liabilities"),
        None,
    )
    debt = next(
        (item.get("value") for item in quote.get("financials", {}).get("balanceSheet", []) if item.get("label") == "Debt"),
        None,
    )
    cash = next(
        (item.get("value") for item in quote.get("financials", {}).get("balanceSheet", []) if item.get("label") == "Cash and equivalents"),
        None,
    )
    revenue = next(
        (item.get("value") for item in quote.get("financials", {}).get("incomeStatement", []) if item.get("label") == "Revenue"),
        None,
    )
    net_margin = quote.get("financials", {}).get("netMargin")
    fcf = next(
        (item.get("value") for item in quote.get("financials", {}).get("cashFlow", []) if item.get("label") == "Free cash flow"),
        None,
    )

    score = 50
    factors: list[dict[str, Any]] = []
    breakdown: list[dict[str, Any]] = []

    def add_factor(label: str, status: str, delta: int, detail: str, evidence: str) -> None:
        nonlocal score
        score += delta
        item = {
            "label": label,
            "status": status,
            "scoreDelta": delta,
            "detail": detail,
            "evidence": evidence,
        }
        factors.append(item)
        breakdown.append(item)

    if isinstance(pe, (int, float)):
        if pe < 16:
            add_factor("Valuation", "supportive", 12, f"Trailing P/E near {pe:.1f} screens inexpensive versus a broad large-cap growth hurdle.", f"{pe:.1f}x P/E")
        elif pe < 25:
            add_factor("Valuation", "supportive", 6, f"Trailing P/E near {pe:.1f} is not demanding if earnings quality holds.", f"{pe:.1f}x P/E")
        elif pe > 45:
            add_factor("Valuation", "watch", -14, f"Trailing P/E near {pe:.1f} embeds a premium outcome and leaves little room for estimate disappointment.", f"{pe:.1f}x P/E")
        elif pe > 32:
            add_factor("Valuation", "watch", -9, f"Trailing P/E near {pe:.1f} requires sustained execution to justify the multiple.", f"{pe:.1f}x P/E")
        else:
            add_factor("Valuation", "neutral", 1, f"Trailing P/E near {pe:.1f} sits in a middle valuation band.", f"{pe:.1f}x P/E")
    else:
        add_factor("Valuation", "missing", -2, "Trailing P/E was not available, so the rating gives less credit for valuation.", "P/E unavailable")

    if isinstance(one_year, (int, float)):
        if one_year > 0.30:
            delta = 9
            detail = f"One-year return is {one_year * 100:.1f}%, showing strong market sponsorship."
            if isinstance(one_month, (int, float)) and one_month > 0.15:
                delta -= 3
                detail += f" The near-term move is extended at {one_month * 100:.1f}% over one month."
            add_factor("Trend", "supportive", delta, detail, f"1Y {one_year * 100:+.1f}%")
        elif one_year > 0.08:
            add_factor("Trend", "supportive", 5, f"One-year return is {one_year * 100:.1f}%, a positive but less explosive trend.", f"1Y {one_year * 100:+.1f}%")
        elif one_year < -0.12:
            add_factor("Trend", "watch", -8, f"One-year return is {one_year * 100:.1f}%, so the tape has not confirmed improving fundamentals.", f"1Y {one_year * 100:+.1f}%")
        else:
            add_factor("Trend", "neutral", 0, f"One-year return is {one_year * 100:.1f}%, which keeps the trend signal neutral.", f"1Y {one_year * 100:+.1f}%")

    if isinstance(three_month, (int, float)) and isinstance(one_month, (int, float)) and abs(one_month) > 0.12:
        add_factor(
            "Near-term setup",
            "watch" if one_month > 0 else "neutral",
            -2 if one_month > 0 else -3,
            f"One-month move is {one_month * 100:+.1f}% versus {three_month * 100:+.1f}% over three months; the short-term setup may be crowded.",
            f"1M {one_month * 100:+.1f}%",
        )

    if isinstance(beta, (int, float)):
        if beta > 1.35:
            add_factor("Market sensitivity", "watch", -8, f"Computed beta is {beta:.2f}, implying elevated drawdown sensitivity versus SPY.", f"Beta {beta:.2f}")
        elif beta < 0.8:
            add_factor("Market sensitivity", "supportive", 4, f"Computed beta is {beta:.2f}, below broad-market sensitivity.", f"Beta {beta:.2f}")
        else:
            add_factor("Market sensitivity", "neutral", 0, f"Computed beta is {beta:.2f}, near broad-market sensitivity.", f"Beta {beta:.2f}")

    if isinstance(volatility, (int, float)):
        if volatility > 0.45:
            add_factor("Volatility", "watch", -6, f"Annualized volatility is about {volatility * 100:.1f}%, increasing path risk.", f"Vol {volatility * 100:.1f}%")
        elif volatility < 0.25:
            add_factor("Volatility", "supportive", 3, f"Annualized volatility is about {volatility * 100:.1f}%, a controlled tape for a public equity demo.", f"Vol {volatility * 100:.1f}%")

    if isinstance(net_margin, (int, float)):
        if net_margin > 0.25:
            add_factor("Profitability", "supportive", 12, f"Latest annual net margin is {net_margin * 100:.1f}%, pointing to unusually strong earnings quality.", f"Margin {net_margin * 100:.1f}%")
        elif net_margin > 0.10:
            add_factor("Profitability", "supportive", 7, f"Latest annual net margin is {net_margin * 100:.1f}%, supportive for quality.", f"Margin {net_margin * 100:.1f}%")
        elif net_margin < 0:
            add_factor("Profitability", "watch", -12, "Latest annual net margin is negative, so the model penalizes quality.", "Negative margin")
        else:
            add_factor("Profitability", "neutral", -2, f"Latest annual net margin is {net_margin * 100:.1f}%, leaving quality less differentiated.", f"Margin {net_margin * 100:.1f}%")

    if isinstance(fcf, (int, float)):
        if fcf > 0:
            fcf_yield = fcf / market_cap if isinstance(market_cap, (int, float)) and market_cap else None
            yield_text = f", about {fcf_yield * 100:.1f}% of market cap" if isinstance(fcf_yield, (int, float)) else ""
            add_factor("Cash generation", "supportive", 7, f"Latest annual free cash flow is positive at {money_phrase(fcf)}{yield_text}.", f"FCF {money_phrase(fcf)}")
        else:
            add_factor("Cash generation", "watch", -8, "Latest annual free cash flow is negative, creating funding and execution risk.", "FCF negative")

    if isinstance(assets, (int, float)) and isinstance(liabilities, (int, float)) and assets:
        liability_ratio = liabilities / assets
        if liability_ratio < 0.45:
            add_factor("Balance sheet", "supportive", 5, f"Liabilities are {liability_ratio * 100:.1f}% of assets, giving the balance sheet room in this simplified lens.", f"L/A {liability_ratio * 100:.1f}%")
        elif liability_ratio > 0.75:
            add_factor("Balance sheet", "watch", -7, f"Liabilities are {liability_ratio * 100:.1f}% of assets, so leverage deserves review.", f"L/A {liability_ratio * 100:.1f}%")
        else:
            add_factor("Balance sheet", "neutral", 0, f"Liabilities are {liability_ratio * 100:.1f}% of assets, a middle-of-road balance sheet read.", f"L/A {liability_ratio * 100:.1f}%")

    if isinstance(debt, (int, float)) and isinstance(cash, (int, float)) and cash:
        debt_cash = debt / cash
        if debt_cash <= 1:
            add_factor("Liquidity", "supportive", 3, f"Debt is {debt_cash:.1f}x cash and equivalents in the latest annual filing.", f"Debt/cash {debt_cash:.1f}x")
        elif debt_cash > 3:
            add_factor("Liquidity", "watch", -5, f"Debt is {debt_cash:.1f}x cash and equivalents, so refinancing/liquidity should be checked.", f"Debt/cash {debt_cash:.1f}x")

    if isinstance(revenue, (int, float)) and isinstance(market_cap, (int, float)) and revenue:
        sales_multiple = market_cap / revenue
        if sales_multiple > 18:
            add_factor("Scale versus price", "watch", -5, f"Market cap is about {sales_multiple:.1f}x latest annual revenue, a demanding scale-to-price setup.", f"MC/revenue {sales_multiple:.1f}x")
        elif sales_multiple < 4:
            add_factor("Scale versus price", "supportive", 4, f"Market cap is about {sales_multiple:.1f}x latest annual revenue, less stretched on sales.", f"MC/revenue {sales_multiple:.1f}x")

    score = max(5, min(95, score))
    if score >= 68:
        stance = "Constructive"
    elif score <= 38:
        stance = "Cautious"
    else:
        stance = "Balanced"
    if score >= 82:
        grade = "A"
    elif score >= 72:
        grade = "B+"
    elif score >= 62:
        grade = "B"
    elif score >= 52:
        grade = "C+"
    elif score >= 42:
        grade = "C"
    else:
        grade = "D"

    supportive_count = len([factor for factor in factors if factor["status"] == "supportive"])
    watch_count = len([factor for factor in factors if factor["status"] == "watch"])
    if supportive_count > watch_count + 1:
        signal = "Quality-led setup"
    elif watch_count > supportive_count:
        signal = "Expectation-risk setup"
    else:
        signal = "Mixed quality versus risk setup"

    top_supportive = [factor for factor in factors if factor["status"] == "supportive"][:3]
    top_watch = [factor for factor in factors if factor["status"] == "watch"][:3]
    thesis = [
        f"{signal}: the model balances {supportive_count} supportive signal(s) against {watch_count} watch item(s).",
        top_supportive[0]["detail"] if top_supportive else "The model did not find a high-conviction supportive factor in available public data.",
        top_watch[0]["detail"] if top_watch else "No major watch item crossed the model's rule thresholds.",
    ]

    return {
        "stance": stance,
        "score": score,
        "grade": grade,
        "signal": signal,
        "method": "Rule-based Market Desk rating using valuation, trend, quality, cash flow, balance sheet, and path-risk signals. This is not external analyst consensus.",
        "consensusStatus": "External analyst consensus is not shown because the reliable no-key consensus feed was unavailable.",
        "factors": factors[:9],
        "scoreBreakdown": breakdown[:9],
        "thesis": thesis,
    }


async def market_snapshot(ticker: str) -> dict[str, Any]:
    cached = _quote_cache.get(ticker)
    if cached and time.monotonic() - cached[0] < QUOTE_CACHE_SECONDS:
        return cached[1]

    async with httpx.AsyncClient() as client:
        stooq_result, yahoo_result, sec_result, yahoo_fundamentals, spy_result = await asyncio.gather(
            fetch_stooq_quote(client, ticker),
            fetch_yahoo_chart(client, ticker),
            fetch_sec_profile(client, ticker),
            fetch_yahoo_fundamentals(client, ticker),
            fetch_yahoo_chart(client, "SPY"),
            return_exceptions=True,
        )

        if isinstance(stooq_result, Exception) and isinstance(yahoo_result, Exception):
            raise stooq_result

        quote = stooq_result if isinstance(stooq_result, dict) else {
            "ticker": ticker,
            "companyName": ticker,
            "currency": "USD",
            "price": None,
            "change": None,
            "changePercent": None,
            "changeBasis": "previous close from public chart feed",
            "open": None,
            "dayHigh": None,
            "dayLow": None,
            "volume": None,
            "marketCap": None,
            "sector": None,
            "industry": None,
            "fiftyTwoWeekHigh": None,
            "fiftyTwoWeekLow": None,
            "beta": None,
            "peRatio": None,
            "dividendYield": None,
            "businessOverview": None,
            "chartPoints": [],
            "sessionPoints": [],
            "source": "Yahoo Finance public chart endpoint",
            "sourceStatus": "online",
            "sourceNote": "Quote loaded from Yahoo Finance's public chart endpoint.",
            "lastUpdated": utc_now(),
        }

        source_notes = [quote.get("sourceNote")]
        data_quality = []
        if isinstance(yahoo_result, dict):
            for key, value in yahoo_result.items():
                if value not in (None, "", []):
                    quote[key] = value
            previous_close = previous_trading_close(quote.get("chartPoints") or [])
            if isinstance(quote.get("price"), (int, float)) and isinstance(previous_close, (int, float)):
                quote["change"] = quote["price"] - previous_close
                quote["changePercent"] = (quote["change"] / previous_close) * 100 if previous_close else None
                quote["changeBasis"] = "previous trading-day close from Yahoo chart data"
            source_notes.append(yahoo_result.get("sourceNote"))
        else:
            data_quality.append(f"Yahoo chart enrichment failed ({type(yahoo_result).__name__}).")

        if isinstance(sec_result, dict) and sec_result.get("sourceStatus") == "online":
            if sec_result.get("companyName"):
                quote["companyName"] = sec_result["companyName"]
            quote["sector"] = quote.get("sector") or sec_result.get("sector")
            quote["industry"] = quote.get("industry") or sec_result.get("industry")
            quote["exchange"] = quote.get("exchange") or sec_result.get("exchange")
            quote["cik"] = sec_result.get("cik")
            quote["sic"] = sec_result.get("sic")
            quote["financials"] = sec_result.get("financials")
            quote["latestFilingDate"] = sec_result.get("latestFilingDate")
            source_notes.append("SEC submissions/companyfacts added sector, industry, shares, and statements.")
        elif isinstance(sec_result, Exception):
            data_quality.append(f"SEC enrichment failed ({type(sec_result).__name__}).")

        if isinstance(yahoo_fundamentals, dict):
            for key in ["peRatio", "epsTtm", "marketCap"]:
                if yahoo_fundamentals.get(key) is not None:
                    quote[key] = yahoo_fundamentals[key]
            source_notes.append("Yahoo fundamentals time-series added valuation fields when available.")
        else:
            data_quality.append(f"Yahoo fundamentals failed ({type(yahoo_fundamentals).__name__}).")

        shares = quote.get("financials", {}).get("sharesOutstanding") if isinstance(quote.get("financials"), dict) else None
        if quote.get("marketCap") is None and isinstance(shares, (int, float)) and isinstance(quote.get("price"), (int, float)):
            quote["marketCap"] = shares * quote["price"]

        chart_points = quote.get("chartPoints") or []
        spy_points = spy_result.get("chartPoints", []) if isinstance(spy_result, dict) else []
        if ticker == "SPY":
            spy_points = chart_points
        technicals = build_technicals(chart_points, spy_points, quote.get("dividends") or [], quote.get("price"))
        quote["technicals"] = technicals
        quote["beta"] = quote.get("beta") or technicals.get("beta")
        quote["dividendYield"] = quote.get("dividendYield") or technicals.get("dividendYield")
        quote["analystView"] = analyst_lens_for_quote(quote)
        quote["sourceStatus"] = "degraded" if data_quality else "online"
        quote["sourceNote"] = " ".join(note for note in unique_ordered([note for note in source_notes if note]) if note)
        quote["dataQuality"] = data_quality or ["Public data feeds responded; fields are still delayed and should be independently verified."]
        quote["businessOverview"] = quote.get("businessOverview") or profile_for_ticker(ticker).get("overview")

    _quote_cache[ticker] = (time.monotonic(), quote)
    return quote


def risk_score_for_quote(quote: dict[str, Any]) -> tuple[int, str]:
    change_percent = abs(quote.get("changePercent") or 0)
    sector = (quote.get("sector") or "").lower()
    score = 38 + min(28, int(change_percent * 7))
    if any(word in sector for word in ["technology", "consumer cyclical", "communication"]):
        score += 10
    if any(word in sector for word in ["healthcare", "industrials", "financial"]):
        score += 4
    if quote.get("sourceStatus") == "degraded":
        score += 8
    beta = quote.get("beta")
    volatility = quote.get("technicals", {}).get("volatility")
    pe_ratio = quote.get("peRatio")
    if isinstance(beta, (int, float)) and beta > 1.25:
        score += min(12, int((beta - 1) * 18))
    if isinstance(volatility, (int, float)) and volatility > 0.35:
        score += min(10, int((volatility - 0.35) * 40))
    if isinstance(pe_ratio, (int, float)) and pe_ratio > 35:
        score += 8
    score = max(8, min(92, score))
    if score >= 68:
        return score, "Elevated"
    if score >= 42:
        return score, "Moderate"
    return score, "Measured"


def money_phrase(value: Any) -> str:
    if not isinstance(value, (int, float)):
        return "unavailable"
    abs_value = abs(value)
    if abs_value >= 1_000_000_000_000:
        return f"${value / 1_000_000_000_000:.2f}T"
    if abs_value >= 1_000_000_000:
        return f"${value / 1_000_000_000:.1f}B"
    if abs_value >= 1_000_000:
        return f"${value / 1_000_000:.1f}M"
    return f"${value:,.2f}"


def percent_phrase(value: Any) -> str:
    if not isinstance(value, (int, float)):
        return "unavailable"
    return f"{value * 100:+.1f}%"


def ratio_phrase(value: Any, suffix: str = "x") -> str:
    if not isinstance(value, (int, float)):
        return "unavailable"
    return f"{value:.1f}{suffix}"


def statement_value(financials: dict[str, Any], section: str, label: str) -> float | int | None:
    for item in financials.get(section, []) if isinstance(financials, dict) else []:
        if item.get("label") == label and isinstance(item.get("value"), (int, float)):
            return item["value"]
    return None


def sentence_list(*items: str | None) -> str:
    clean = [item for item in items if item]
    return " ".join(clean)


def path_risk_sentence(beta: Any, volatility: Any) -> str:
    beta_text = f"beta {beta:.2f}" if isinstance(beta, (int, float)) else "unavailable beta"
    volatility_text = f"{percent_phrase(volatility)} annualized volatility" if isinstance(volatility, (int, float)) else "unavailable volatility"
    prefix = f"Path risk: {beta_text} and {volatility_text}."
    if isinstance(beta, (int, float)) and isinstance(volatility, (int, float)):
        if beta > 1.35 or volatility > 0.45:
            return f"{prefix} Drawdown sensitivity is elevated, so a bullish fundamental view still needs disciplined entry timing."
        if beta < 0.8 and volatility < 0.25:
            return f"{prefix} The tape looks controlled; the bear case is more about valuation, execution, and data gaps than market sensitivity."
        if beta < 0.8:
            return f"{prefix} Market sensitivity is below average, but the setup still needs confirmation from fundamentals and news flow."
        if volatility < 0.25:
            return f"{prefix} Volatility is contained, so the risk discussion should focus on valuation and fundamentals."
    if isinstance(beta, (int, float)):
        return f"Path risk: {beta_text}. Without a clean volatility estimate, the desk treats position timing and catalysts as the main unknowns."
    if isinstance(volatility, (int, float)):
        return f"Path risk: {volatility_text}. Without beta, the desk leans on volatility, trend, and fundamentals to frame entry risk."
    return "Path risk: public feeds did not provide enough beta or volatility coverage, so entry risk needs source-document and chart review."


def factor_detail_list(factors: list[dict[str, Any]], status: str, limit: int = 2) -> str:
    details = []
    for factor in factors:
        if factor.get("status") == status and factor.get("detail"):
            evidence = factor.get("evidence")
            details.append(f"{factor['detail']} ({evidence})" if evidence else factor["detail"])
        if len(details) == limit:
            break
    return " ".join(details)


def fallback_brief(quote: dict[str, Any]) -> dict[str, Any]:
    ticker = quote["ticker"]
    name = quote.get("companyName") or ticker
    sector = quote.get("sector") or "the available market segment"
    industry = quote.get("industry") or "its operating category"
    price = quote.get("price")
    change_percent = quote.get("changePercent")
    direction = "above" if (quote.get("change") or 0) >= 0 else "below"
    risk_score, risk_label = risk_score_for_quote(quote)
    technicals = quote.get("technicals", {})
    financials = quote.get("financials", {})
    analyst_view = quote.get("analystView", {})
    one_year = technicals.get("oneYearReturn")
    one_month = technicals.get("oneMonthReturn")
    beta = quote.get("beta")
    pe_ratio = quote.get("peRatio")
    market_cap = quote.get("marketCap")
    dividend_yield = quote.get("dividendYield")
    net_margin = financials.get("netMargin")
    volatility = technicals.get("volatility")
    three_month = technicals.get("threeMonthReturn")
    ma20 = technicals.get("ma20")
    ma50 = technicals.get("ma50")
    revenue = statement_value(financials, "incomeStatement", "Revenue")
    cash = statement_value(financials, "balanceSheet", "Cash and equivalents")
    debt = statement_value(financials, "balanceSheet", "Debt")
    assets = statement_value(financials, "balanceSheet", "Total assets")
    liabilities = statement_value(financials, "balanceSheet", "Total liabilities")
    fcf = next(
        (item.get("value") for item in financials.get("cashFlow", []) if item.get("label") == "Free cash flow"),
        None,
    )
    fcf_yield = fcf / market_cap if isinstance(fcf, (int, float)) and isinstance(market_cap, (int, float)) and market_cap else None
    sales_multiple = market_cap / revenue if isinstance(market_cap, (int, float)) and isinstance(revenue, (int, float)) and revenue else None
    debt_cash = debt / cash if isinstance(debt, (int, float)) and isinstance(cash, (int, float)) and cash else None
    liability_ratio = liabilities / assets if isinstance(liabilities, (int, float)) and isinstance(assets, (int, float)) and assets else None
    price_context = (
        f"The latest delayed quote is ${price:,.2f}"
        if isinstance(price, (int, float))
        else "A current quote was not available"
    )
    move_context = (
        f", trading {direction} its {quote.get('changeBasis', 'reference price')} by {abs(change_percent):.2f}%."
        if isinstance(change_percent, (int, float))
        else "."
    )
    price_vs_trend = ""
    if isinstance(price, (int, float)) and isinstance(ma20, (int, float)) and isinstance(ma50, (int, float)):
        price_vs_trend = f" Price is {((price - ma20) / ma20) * 100:+.1f}% versus the 20-day average and {((price - ma50) / ma50) * 100:+.1f}% versus the 50-day average."

    valuation_summary = (
        f"{ratio_phrase(pe_ratio)} trailing P/E"
        if isinstance(pe_ratio, (int, float))
        else "unavailable trailing P/E"
    )
    quality_summary = (
        f"{percent_phrase(net_margin)} net margin and {money_phrase(fcf)} latest free cash flow"
        if isinstance(net_margin, (int, float)) or isinstance(fcf, (int, float))
        else "limited profitability and cash-flow data"
    )
    risk_summary = (
        f"beta {beta:.2f} and {percent_phrase(volatility)} annualized volatility"
        if isinstance(beta, (int, float)) and isinstance(volatility, (int, float))
        else f"beta {beta:.2f}" if isinstance(beta, (int, float)) else "limited volatility data"
    )
    rating_sentence = (
        f"The Market Desk lens rates it {analyst_view.get('stance', 'Balanced')} "
        f"({analyst_view.get('grade', 'C+')}, {analyst_view.get('score', risk_score)}/100), "
        f"a {analyst_view.get('signal', 'mixed setup').lower()}."
    )
    evidence = [
        {"label": "Valuation", "value": valuation_summary, "tone": "watch" if isinstance(pe_ratio, (int, float)) and pe_ratio > 32 else "supportive"},
        {"label": "Quality", "value": quality_summary, "tone": "supportive" if isinstance(net_margin, (int, float)) and net_margin > 0.10 else "neutral"},
        {"label": "Path risk", "value": risk_summary, "tone": "watch" if isinstance(beta, (int, float)) and beta > 1.25 else "neutral"},
        {"label": "Trend", "value": f"1Y {percent_phrase(one_year)}, 3M {percent_phrase(three_month)}", "tone": "supportive" if isinstance(one_year, (int, float)) and one_year > 0.08 else "neutral"},
    ]
    factors = analyst_view.get("scoreBreakdown") or analyst_view.get("factors") or []
    supportive_detail = factor_detail_list(factors, "supportive")
    watch_detail = factor_detail_list(factors, "watch")
    missing_detail = factor_detail_list(factors, "missing", 1)
    improve_trigger = sentence_list(
        f"A stronger rating would need the watch list to ease: {watch_detail}" if watch_detail else None,
        "If valuation is the main pressure point, better forward earnings or a lower multiple would matter most." if isinstance(pe_ratio, (int, float)) and pe_ratio > 32 else None,
        "If trend is weak, improving one-month and three-month performance would raise conviction." if isinstance(three_month, (int, float)) and three_month < 0 else None,
    ) or "A stronger rating would need cleaner valuation, better trend confirmation, or improved cash-flow evidence."
    weaken_trigger = sentence_list(
        "A weaker rating would follow if supportive factors roll over:",
        supportive_detail if supportive_detail else None,
        "Margin deterioration, weaker free cash flow, or a balance-sheet surprise would matter quickly." if isinstance(net_margin, (int, float)) or isinstance(fcf, (int, float)) else None,
    ) or "A weaker rating would follow if price strength fades while fundamentals remain unconfirmed."
    rating_drivers = [
        {
            "label": "Supports rating",
            "tone": "supportive",
            "detail": supportive_detail or "No high-conviction supportive factor cleared the current thresholds.",
        },
        {
            "label": "Pressure points",
            "tone": "watch" if watch_detail else "neutral",
            "detail": watch_detail or "No major watch item crossed the desk's rule thresholds.",
        },
        {
            "label": "Could improve if",
            "tone": "neutral",
            "detail": improve_trigger,
        },
        {
            "label": "Could weaken if",
            "tone": "watch" if supportive_detail else "neutral",
            "detail": weaken_trigger,
        },
    ]
    if missing_detail:
        rating_drivers.append(
            {
                "label": "Data gap",
                "tone": "neutral",
                "detail": missing_detail,
            }
        )

    bull_case = [
        sentence_list(
            f"Quality: latest annual net margin is {percent_phrase(net_margin)} and free cash flow is {money_phrase(fcf)}"
            if isinstance(net_margin, (int, float)) or isinstance(fcf, (int, float))
            else None,
            f"({percent_phrase(fcf_yield)} FCF yield on market cap)." if isinstance(fcf_yield, (int, float)) else None,
            "That gives the business more room to fund reinvestment, debt reduction, or shareholder returns." if isinstance(fcf, (int, float)) and fcf > 0 else None,
        ),
        sentence_list(
            f"Trend: one-year return is {percent_phrase(one_year)}, three-month return is {percent_phrase(three_month)}, and one-month return is {percent_phrase(one_month)}."
            if isinstance(one_year, (int, float)) or isinstance(three_month, (int, float)) or isinstance(one_month, (int, float))
            else None,
            price_vs_trend.strip() if price_vs_trend else None,
        ),
        sentence_list(
            f"Balance sheet and scale: cash is {money_phrase(cash)}, debt is {money_phrase(debt)}, and liabilities/assets are {percent_phrase(liability_ratio)}."
            if isinstance(cash, (int, float)) or isinstance(debt, (int, float)) or isinstance(liability_ratio, (int, float))
            else None,
            f"Market cap is {ratio_phrase(sales_multiple)} latest annual revenue." if isinstance(sales_multiple, (int, float)) else None,
        ),
    ]
    bull_case = [item for item in bull_case if item]
    if len(bull_case) < 3:
        bull_case.append(
            f"Business context: SEC classification places {name} in {industry} within {sector}, giving the analysis a real operating frame instead of a ticker-only summary."
        )

    bear_case = [
        f"Valuation: {valuation_summary} and {ratio_phrase(sales_multiple)} market-cap-to-revenue mean expectations are visible in the price."
        if isinstance(pe_ratio, (int, float)) or isinstance(sales_multiple, (int, float))
        else "Valuation risk cannot be fully assessed because P/E and revenue multiple are unavailable.",
        path_risk_sentence(beta, volatility),
    ]
    if isinstance(debt_cash, (int, float)) and debt_cash > 3:
        bear_case.append(f"Balance-sheet pressure: debt is {ratio_phrase(debt_cash)} cash, so liquidity and refinancing deserve review.")
    elif isinstance(liability_ratio, (int, float)) and liability_ratio > 0.75:
        bear_case.append(f"Balance-sheet pressure: liabilities are {percent_phrase(liability_ratio)} of assets, which limits flexibility if fundamentals soften.")
    else:
        bear_case.append("Data risk: the model has no forward estimates, verified price targets, or management guidance, so catalysts and consensus still require source-document review.")

    return {
        "summary": (
            f"{name} ({ticker}) screens as a {sector} / {industry} security with {money_phrase(market_cap)} market cap, "
            f"{valuation_summary}, {quality_summary}, and {risk_summary}. {rating_sentence}"
        ),
        "businessOverview": quote.get("businessOverview")
        or f"{name} is classified by public filings as {industry} inside {sector}. The current view combines delayed quote data, SEC filings, chart-derived risk metrics, and local AI commentary.",
        "bullCase": bull_case[:4],
        "bearCase": bear_case[:4],
        "keyRisks": [
            f"{industry} fundamentals can change quickly through margins, demand, cash conversion, and capital allocation.",
            f"Balance-sheet watch: debt/cash is {ratio_phrase(debt_cash)} and liabilities/assets are {percent_phrase(liability_ratio)}." if isinstance(debt_cash, (int, float)) or isinstance(liability_ratio, (int, float)) else "Balance-sheet risk is harder to score because cash, debt, assets, or liabilities are incomplete.",
            f"Dividend yield is {percent_phrase(dividend_yield)}; income support is minimal when yield is near zero.",
        ],
        "watchNext": [
            f"Review the latest SEC filing date: {quote.get('latestFilingDate') or 'unavailable'}.",
            f"Compare {valuation_summary}, {risk_summary}, and margin profile against direct peers before calling it cheap or expensive.",
            "Check whether the next earnings report changes revenue growth, margin durability, free cash flow, and forward guidance.",
        ],
        "evidence": evidence,
        "ratingDrivers": rating_drivers[:5],
        "ratingRationale": rating_sentence,
        "riskScore": risk_score,
        "riskLabel": risk_label,
        "confidenceLabel": "Demo confidence",
        "disclaimer": "Generated for demo purposes, not investment advice.",
        "source": "deterministic-fallback",
    }


def compact_financials(financials: dict[str, Any] | None) -> dict[str, Any]:
    if not financials:
        return {}
    return {
        "balanceSheet": financials.get("balanceSheet", []),
        "incomeStatement": financials.get("incomeStatement", []),
        "cashFlow": financials.get("cashFlow", []),
        "netMargin": financials.get("netMargin"),
        "sharesOutstanding": financials.get("sharesOutstanding"),
        "latestFilingDate": financials.get("latestFilingDate"),
    }


def analysis_context(quote: dict[str, Any]) -> dict[str, Any]:
    return {
        "ticker": quote.get("ticker"),
        "companyName": quote.get("companyName"),
        "sector": quote.get("sector"),
        "industry": quote.get("industry"),
        "exchange": quote.get("exchange"),
        "price": quote.get("price"),
        "changePercent": quote.get("changePercent"),
        "changeBasis": quote.get("changeBasis"),
        "marketCap": quote.get("marketCap"),
        "peRatio": quote.get("peRatio"),
        "epsTtm": quote.get("epsTtm"),
        "beta": quote.get("beta"),
        "dividendYield": quote.get("dividendYield"),
        "fiftyTwoWeekHigh": quote.get("fiftyTwoWeekHigh"),
        "fiftyTwoWeekLow": quote.get("fiftyTwoWeekLow"),
        "volume": quote.get("volume"),
        "businessOverview": quote.get("businessOverview"),
        "technicals": quote.get("technicals"),
        "financials": compact_financials(quote.get("financials")),
        "analystView": quote.get("analystView"),
        "dataQuality": quote.get("dataQuality"),
        "latestFilingDate": quote.get("latestFilingDate"),
        "sources": {
            "quote": quote.get("source"),
            "note": quote.get("sourceNote"),
        },
    }


def extract_json_object(text: str) -> dict[str, Any] | None:
    stripped = text.strip()
    if stripped.startswith("```"):
        stripped = stripped.strip("`")
        stripped = stripped.removeprefix("json").strip()
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        start = stripped.find("{")
        end = stripped.rfind("}")
        if start >= 0 and end > start:
            try:
                return json.loads(stripped[start : end + 1])
            except json.JSONDecodeError:
                return None
    return None


UNGROUNDED_TERMS = [
    "analyst upgrade",
    "antitrust",
    "customer win",
    "lawsuit",
    "price target",
    "regulatory",
    "supply chain",
]


def grounded_terms(quote: dict[str, Any]) -> set[str]:
    terms = {
        (quote.get("ticker") or "").lower(),
        "52-week",
        "beta",
        "cash",
        "data",
        "debt",
        "dividend",
        "filing",
        "free cash flow",
        "margin",
        "market cap",
        "p/e",
        "profit",
        "revenue",
        "return",
        "sec",
        "valuation",
        "volume",
        "yield",
    }
    for field in ["companyName", "sector", "industry", "exchange"]:
        value = quote.get(field)
        if isinstance(value, str):
            for token in re.findall(r"[a-zA-Z]{4,}", value.lower()):
                terms.add(token)
    return {term for term in terms if term}


def clean_generated_text(value: Any, limit: int = 420) -> str | None:
    if not isinstance(value, str):
        return None
    replacements = {
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2013": "-",
        "\u2014": "-",
        "\u00d7": "x",
        "\u202f": " ",
        "\u00a0": " ",
    }
    clean = value
    for source, target in replacements.items():
        clean = clean.replace(source, target)
    clean = " ".join(clean.split())
    return clean[:limit] if clean else None


def token_similarity(left: str, right: str) -> float:
    left_tokens = set(re.findall(r"[a-z0-9.]+", left.lower()))
    right_tokens = set(re.findall(r"[a-z0-9.]+", right.lower()))
    if not left_tokens or not right_tokens:
        return 0.0
    return len(left_tokens & right_tokens) / max(1, min(len(left_tokens), len(right_tokens)))


def grounded_summary(value: Any, quote: dict[str, Any]) -> str | None:
    clean = clean_generated_text(value, 560)
    if not clean:
        return None
    lowered = clean.lower()
    identity_terms = [str(quote.get("ticker") or "").lower(), str(quote.get("companyName") or "").lower()]
    identity_terms.extend(token for token in re.findall(r"[a-zA-Z]{4,}", str(quote.get("companyName") or "").lower()))
    metric_terms = [
        "p/e",
        "market cap",
        "beta",
        "margin",
        "free cash",
        "cash flow",
        "revenue",
        "volatility",
        "dividend",
        str(quote.get("sector") or "").lower(),
        str(quote.get("industry") or "").lower(),
    ]
    has_identity = any(term and term in lowered for term in identity_terms)
    has_metric = any(term and term in lowered for term in metric_terms) and any(char.isdigit() for char in clean)
    return clean if has_identity and has_metric else None


def grounded_ai_list(value: Any, fallback: list[str], quote: dict[str, Any]) -> list[str]:
    if not isinstance(value, list):
        return fallback
    terms = grounded_terms(quote)
    accepted: list[str] = []
    for item in value:
        clean = clean_generated_text(item, 260)
        if not clean:
            continue
        lowered = clean.lower()
        if not clean or any(term in lowered for term in UNGROUNDED_TERMS):
            continue
        if any(term in lowered for term in terms):
            accepted.append(clean)
    final: list[str] = []
    for item in accepted + fallback:
        if any(token_similarity(item, existing) > 0.45 for existing in final):
            continue
        final.append(item)
        if len(final) == 3:
            break
    return final[:3] if final else fallback[:3]


async def ollama_brief(quote: dict[str, Any], base: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    context = analysis_context(quote)
    fallback_context = {
        key: base[key]
        for key in [
            "summary",
            "businessOverview",
            "bullCase",
            "bearCase",
            "keyRisks",
            "watchNext",
            "riskScore",
            "riskLabel",
            "confidenceLabel",
            "disclaimer",
            "evidence",
            "ratingDrivers",
            "ratingRationale",
        ]
    }
    context_subset = {
        key: context.get(key)
        for key in [
            "ticker",
            "companyName",
            "sector",
            "industry",
            "price",
            "changePercent",
            "changeBasis",
            "marketCap",
            "peRatio",
            "beta",
            "dividendYield",
            "technicals",
            "financials",
            "analystView",
            "latestFilingDate",
            "dataQuality",
        ]
    }
    prompt = (
        "Return compact valid JSON only. No markdown and no prose outside JSON. "
        "Use ASCII characters only. "
        "Use this fallback draft as the source of truth; sharpen wording but do not add facts. "
        "Keep the same schema and keep each list at exactly three concise, analyst-style strings. "
        "Every bullCase and bearCase item must cite at least one metric from the context and explain why that metric matters. "
        "Avoid generic phrases like strong fundamentals, uncertainty, competitive landscape, or macro risk unless tied to a metric shown in context. "
        "Do not invent analyst ratings, price targets, news, customers, competitors, regulation, lawsuits, "
        "supply-chain events, guidance, or catalysts. "
        f"Fallback draft JSON: {json.dumps(fallback_context, ensure_ascii=True)} "
        f"Context JSON: {json.dumps(context_subset, ensure_ascii=True)}"
    )
    payload = {
        "model": DEFAULT_MODEL,
        "prompt": prompt,
        "stream": False,
        "options": {"temperature": 0.1, "num_predict": 5000},
    }
    async with httpx.AsyncClient() as client:
        response = await client.post(
            f"{OLLAMA_BASE_URL}/api/generate",
            json=payload,
            timeout=AI_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        raw = response.json().get("response", "")

    parsed = extract_json_object(raw)
    if not parsed:
        raise ValueError("Ollama returned non-JSON text.")

    merged = {**base, **parsed, "source": "hybrid-grounded"}
    for key in ["bullCase", "bearCase", "keyRisks", "watchNext"]:
        merged[key] = base[key]
    if not isinstance(merged.get("riskScore"), (int, float)):
        merged["riskScore"] = base["riskScore"]
    else:
        merged["riskScore"] = max(1, min(100, int(merged["riskScore"])))
    if merged.get("riskLabel") not in {"Measured", "Moderate", "Elevated"}:
        merged["riskLabel"] = base["riskLabel"]
    merged["summary"] = base["summary"]
    merged["businessOverview"] = base["businessOverview"]
    merged["evidence"] = base.get("evidence", [])
    merged["ratingDrivers"] = base.get("ratingDrivers", [])
    merged["ratingRationale"] = base.get("ratingRationale")
    merged["confidenceLabel"] = "Grounded hybrid"
    merged["disclaimer"] = "Generated for demo purposes, not investment advice."
    return merged, {
        "status": "online",
        "model": DEFAULT_MODEL,
        "message": "Ollama is reachable; case bullets are retained from the source-grounded Market Desk evidence engine.",
    }


async def research_brief(quote: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    ticker = quote["ticker"]
    cached = _brief_cache.get(ticker)
    if cached and time.monotonic() - cached[0] < QUOTE_CACHE_SECONDS * 3:
        return cached[1], {
            "status": "cached",
            "model": DEFAULT_MODEL,
            "message": "Served a recent research brief from the in-memory cache.",
        }

    base = fallback_brief(quote)
    try:
        brief, ai_status = await ollama_brief(quote, base)
    except ValueError:
        brief = base
        ai_status = {
            "status": "online",
            "model": DEFAULT_MODEL,
            "message": "Ollama is reachable; deterministic grounded brief used because the model output did not pass strict JSON validation.",
        }
    except Exception as error:
        brief = base
        ai_status = {
            "status": "degraded",
            "model": DEFAULT_MODEL,
            "message": f"Ollama is unavailable or slow; using deterministic fallback brief ({type(error).__name__}).",
        }

    _brief_cache[ticker] = (time.monotonic(), brief)
    return brief, ai_status


SEARCH_TRIGGER_TERMS = {
    "analyst",
    "article",
    "breaking",
    "catalyst",
    "consensus",
    "coverage",
    "current",
    "downgrade",
    "earnings date",
    "forecast",
    "guidance",
    "headline",
    "headlines",
    "latest",
    "lawsuit",
    "news",
    "price target",
    "recent",
    "regulation",
    "report",
    "rumor",
    "today",
    "upgrade",
    "what happened",
    "why is",
}


def should_search_web(question: str) -> bool:
    lowered = question.lower()
    return any(term in lowered for term in SEARCH_TRIGGER_TERMS)


def clean_search_text(value: Any, max_length: int = 260) -> str:
    text = " ".join(str(value or "").split())
    text = re.sub(r"[\x00-\x1f\x7f]", " ", text)
    text = re.sub(r"\s*Missing:.*$", "", text, flags=re.IGNORECASE)
    return text[:max_length].strip()


def public_result_url(url: str) -> str | None:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    host = parsed.hostname or ""
    display_host = host.removeprefix("www.")
    if display_host in BLOCKED_SEARCH_DOMAINS:
        return None
    if host in {"localhost", "127.0.0.1", "0.0.0.0"} or host.startswith(("10.", "192.168.", "172.16.", "172.17.", "172.18.", "172.19.", "172.20.", "172.21.", "172.22.", "172.23.", "172.24.", "172.25.", "172.26.", "172.27.", "172.28.", "172.29.", "172.30.", "172.31.")):
        return None
    return url


def build_search_query(question: str, quote: dict[str, Any]) -> str:
    ticker = quote.get("ticker") or ""
    company = quote.get("companyName") or ticker
    query = clean_search_text(f"{ticker} {company} stock {question}", 180)
    return query or clean_search_text(f"{ticker} stock news", 80)


def build_news_query(quote: dict[str, Any]) -> str:
    ticker = quote.get("ticker") or ""
    company = quote.get("companyName") or ticker
    return clean_search_text(f"{ticker} {company} stock news earnings catalysts", 180) or clean_search_text(f"{ticker} stock news", 80)


def normalize_search_results(payload: dict[str, Any], max_results: int = SEARCH_MAX_RESULTS) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    for item in payload.get("results", []):
        url = public_result_url(str(item.get("url") or ""))
        title = clean_search_text(item.get("title"), 140)
        content = clean_search_text(item.get("content"), 320)
        if not url or not title or url in seen_urls:
            continue
        seen_urls.add(url)
        results.append(
            {
                "title": title,
                "url": url,
                "snippet": content,
                "publishedDate": clean_search_text(item.get("publishedDate") or item.get("pubdate"), 48) or None,
                "source": clean_search_text((item.get("engine") or ", ".join(item.get("engines") or [])), 60) or "private metasearch",
            }
        )
        if len(results) >= max_results:
            break
    return results


async def run_metasearch_query(query: str) -> tuple[list[dict[str, Any]], str | None]:
    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(
                f"{SEARCH_BASE_URL}/search",
                params={"q": query, "format": "json", "language": "en", "safesearch": "1"},
                headers=HTTP_HEADERS,
                timeout=SEARCH_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
            payload = response.json()
        return normalize_search_results(payload), None
    except Exception as error:
        return [], type(error).__name__


async def fetch_yahoo_news_results(ticker: str, max_results: int = SEARCH_MAX_RESULTS) -> tuple[list[dict[str, Any]], str | None]:
    url = "https://feeds.finance.yahoo.com/rss/2.0/headline"
    try:
        profile = profile_for_ticker(ticker)
        company_terms = {
            token.lower()
            for token in re.findall(r"[A-Za-z]{4,}", str(profile.get("name") or ""))
            if token.lower() not in {"inc", "corp", "corporation", "company", "limited", "holdings"}
        }
        filter_terms = {ticker.lower(), *company_terms}
        async with httpx.AsyncClient() as client:
            response = await public_get(
                client,
                url,
                params={"s": yahoo_symbol(ticker), "region": "US", "lang": "en-US"},
                headers={"user-agent": HTTP_HEADERS["user-agent"], "accept": "application/rss+xml,text/xml,*/*"},
                timeout=SEARCH_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
        root = ET.fromstring(response.text)
        results: list[dict[str, Any]] = []
        for item in root.findall(".//item"):
            title = clean_search_text(item.findtext("title"), 140)
            link = clean_search_text(item.findtext("link"), 400)
            description = clean_search_text(item.findtext("description"), 320)
            published = clean_search_text(item.findtext("pubDate"), 48) or None
            haystack = f"{title} {description}".lower()
            if filter_terms and not any(term in haystack for term in filter_terms):
                continue
            if title and link:
                results.append(
                    {
                        "title": title,
                        "url": link,
                        "content": description,
                        "publishedDate": published,
                        "source": "Yahoo Finance RSS",
                    }
                )
            if len(results) >= max_results:
                break
        return results, None
    except Exception as error:
        return [], type(error).__name__


async def metasearch_search(question: str, quote: dict[str, Any]) -> dict[str, Any]:
    if not should_search_web(question):
        return {
            "status": "skipped",
            "used": False,
            "query": None,
            "message": "Question answered from loaded market data; web search was not needed.",
            "results": [],
        }

    query = build_search_query(question, quote)
    cached = _search_cache.get(query)
    if cached and time.monotonic() - cached[0] < SEARCH_CACHE_SECONDS:
        return {**cached[1], "status": "cached", "message": "Used recent private metasearch web results from cache."}

    results, error_name = await run_metasearch_query(query)
    if error_name:
        results, fallback_error = await fetch_yahoo_news_results(quote.get("ticker") or "", SEARCH_MAX_RESULTS)
        if not results:
            return {
                "status": "degraded",
                "used": False,
                "query": query,
                "message": f"private metasearch search failed ({error_name}); news fallback failed ({fallback_error}).",
                "results": [],
            }
        return {
            "status": "degraded",
            "used": True,
            "query": query,
            "message": f"private metasearch search failed ({error_name}); used {len(results)} Yahoo Finance news result(s) as fallback.",
            "results": results,
        }

    status = "online" if results else "degraded"
    if not results:
        results, fallback_error = await fetch_yahoo_news_results(quote.get("ticker") or "", SEARCH_MAX_RESULTS)
        if results:
            return {
                "status": "degraded",
                "used": True,
                "query": query,
                "message": f"private metasearch returned no usable results; used {len(results)} Yahoo Finance news result(s) as fallback.",
                "results": results,
            }
        return {
            "status": "degraded",
            "used": False,
            "query": query,
            "message": f"private metasearch returned no usable public results; news fallback failed ({fallback_error}).",
            "results": [],
        }
    search_context = {
        "status": status,
        "used": bool(results),
        "query": query,
        "message": f"Used {len(results)} private metasearch web result(s)." if results else "private metasearch returned no usable public results.",
        "results": results,
    }
    _search_cache[query] = (time.monotonic(), search_context)
    return search_context


async def stock_news(quote: dict[str, Any]) -> dict[str, Any]:
    query = build_news_query(quote)
    cached = _news_cache.get(query)
    if cached and time.monotonic() - cached[0] < SEARCH_CACHE_SECONDS:
        return {**cached[1], "status": "cached", "message": "Used recent private metasearch news results from cache."}

    results, error_name = await run_metasearch_query(query)
    if error_name:
        results, fallback_error = await fetch_yahoo_news_results(quote.get("ticker") or "", SEARCH_MAX_RESULTS)
        if results:
            news_context = {
                "status": "degraded",
                "used": True,
                "query": query,
                "message": f"private metasearch news lookup failed ({error_name}); loaded {len(results)} Yahoo Finance RSS item(s).",
                "results": results,
            }
            _news_cache[query] = (time.monotonic(), news_context)
            return news_context
        return {
            "status": "degraded",
            "used": False,
            "query": query,
            "message": f"private metasearch news lookup failed ({error_name}); RSS fallback failed ({fallback_error}).",
            "results": [],
        }

    status = "online" if results else "degraded"
    if not results:
        results, fallback_error = await fetch_yahoo_news_results(quote.get("ticker") or "", SEARCH_MAX_RESULTS)
        if results:
            news_context = {
                "status": "degraded",
                "used": True,
                "query": query,
                "message": f"private metasearch returned no usable public news results; loaded {len(results)} Yahoo Finance RSS item(s).",
                "results": results,
            }
            _news_cache[query] = (time.monotonic(), news_context)
            return news_context
        return {
            "status": "degraded",
            "used": False,
            "query": query,
            "message": f"private metasearch returned no usable public news results; RSS fallback failed ({fallback_error}).",
            "results": [],
        }
    news_context = {
        "status": status,
        "used": bool(results),
        "query": query,
        "message": f"Loaded {len(results)} private metasearch news result(s)." if results else "private metasearch returned no usable public news results.",
        "results": results,
    }
    _news_cache[query] = (time.monotonic(), news_context)
    return news_context


def compact_search_context(search: dict[str, Any]) -> dict[str, Any]:
    return {
        "status": search.get("status"),
        "used": search.get("used"),
        "query": search.get("query"),
        "message": search.get("message"),
        "results": [
            {
                "id": index + 1,
                "title": result.get("title"),
                "url": result.get("url"),
                "snippet": result.get("snippet"),
                "publishedDate": result.get("publishedDate"),
                "source": result.get("source"),
            }
            for index, result in enumerate(search.get("results") or [])
        ],
    }


def fallback_chat_answer(question: str, quote: dict[str, Any], brief: dict[str, Any], search: dict[str, Any] | None = None) -> str:
    name = quote.get("companyName") or quote.get("ticker")
    pieces = [
        f"I can answer from the loaded public data for {name}, but the local AI generator was unavailable for this response.",
        f"Price is {money_phrase(quote.get('price'))}; market cap is {money_phrase(quote.get('marketCap'))}; trailing P/E is {quote.get('peRatio'):.1f}x." if isinstance(quote.get("peRatio"), (int, float)) else f"Price is {money_phrase(quote.get('price'))}; market cap is {money_phrase(quote.get('marketCap'))}; trailing P/E is unavailable.",
    ]
    beta = quote.get("beta")
    dividend_yield = quote.get("dividendYield")
    if isinstance(beta, (int, float)):
        pieces.append(f"Computed beta is {beta:.2f}.")
    if isinstance(dividend_yield, (int, float)):
        pieces.append(f"Trailing dividend yield from public dividend events is about {dividend_yield * 100:.2f}%.")
    if brief.get("watchNext"):
        pieces.append("Most relevant next check: " + brief["watchNext"][0])
    if search and search.get("results"):
        top = search["results"][0]
        pieces.append(f"private metasearch web context was available; top result: {top.get('title')} ({top.get('url')}).")
    pieces.append("This is a demo response, not investment advice.")
    return " ".join(pieces)


async def ollama_chat(question: str, quote: dict[str, Any], brief: dict[str, Any], search: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    prompt = {
        "role": "JackGPT Market Desk stock-analysis assistant",
        "rules": [
            "Answer only about the currently loaded security and supplied context.",
            "Do not give financial advice or price targets.",
            "Do not invent news, analyst consensus, filings, competitors, regulation, supply chains, catalysts, or metrics.",
            "If webSearch.used is true, you may use those private metasearch result snippets for current context and cite them as [1], [2], etc.",
            "If webSearch.used is false, do not claim current news or analyst developments.",
            "Treat web snippets as leads, not verified facts; prefer company, SEC, exchange, and investor-relations sources when present.",
            "Loaded market data beats web snippets if prices, ratios, or financial metrics conflict.",
            "Do not overstate a snippet; phrase current web context as 'search results indicate' or 'one result says'.",
            "If the data is missing, say so and explain what would be needed.",
            "Use plain ASCII text with short bullets; do not use tables or markdown headings.",
            "Answer in two to four bullets and finish every bullet cleanly.",
            "Keep the answer concise, specific, and recruiter-demo polished.",
        ],
        "question": question,
        "context": analysis_context(quote),
        "researchBrief": brief,
        "webSearch": compact_search_context(search),
    }
    payload = {
        "model": DEFAULT_MODEL,
        "prompt": json.dumps(prompt, ensure_ascii=True),
        "stream": False,
        "options": {"temperature": 0.2, "num_predict": 1500},
    }
    async with httpx.AsyncClient() as client:
        response = await client.post(
            f"{OLLAMA_BASE_URL}/api/generate",
            json=payload,
            timeout=AI_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        answer = response.json().get("response", "").strip()
    if not answer:
        raise ValueError("Ollama returned an empty chat response.")
    return answer, {
        "status": "online",
        "model": DEFAULT_MODEL,
        "message": "Chat answer generated by the configured local Ollama model.",
    }


def encode_varint(value: int) -> bytes:
    output = bytearray()
    value = int(value)
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            byte |= 0x80
        output.append(byte)
        if not value:
            return bytes(output)


async def read_varint(reader: asyncio.StreamReader) -> int:
    result = 0
    for shift in range(0, 35, 7):
        byte = (await reader.readexactly(1))[0]
        result |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return result
    raise ValueError("Minecraft VarInt is too large.")


def encode_minecraft_string(value: str) -> bytes:
    payload = value.encode("utf-8")
    return encode_varint(len(payload)) + payload


def minecraft_handshake_packet() -> bytes:
    body = b"".join(
        [
            encode_varint(0),
            encode_varint(767),
            encode_minecraft_string(MINECRAFT_PUBLIC_ADDRESS),
            MINECRAFT_PORT.to_bytes(2, "big"),
            encode_varint(1),
        ]
    )
    return encode_varint(len(body)) + body


def minecraft_motd_text(description: Any) -> str:
    if isinstance(description, str):
        return description
    if isinstance(description, dict):
        if isinstance(description.get("text"), str):
            return description["text"]
        extra = description.get("extra")
        if isinstance(extra, list):
            return "".join(str(part.get("text") or "") for part in extra if isinstance(part, dict)).strip()
    return ""


async def minecraft_ping() -> dict[str, Any]:
    started_at = time.monotonic()
    reader: asyncio.StreamReader | None = None
    writer: asyncio.StreamWriter | None = None
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(MINECRAFT_HOST, MINECRAFT_PORT),
            timeout=MINECRAFT_TIMEOUT_SECONDS,
        )
        writer.write(minecraft_handshake_packet())
        writer.write(b"\x01\x00")
        await writer.drain()

        packet_length = await asyncio.wait_for(read_varint(reader), timeout=MINECRAFT_TIMEOUT_SECONDS)
        packet_id = await read_varint(reader)
        payload_length = await read_varint(reader)
        payload = await reader.readexactly(payload_length)
        status = json.loads(payload.decode("utf-8"))

        return {
            "status": "online",
            "app": "JackGPT Minecraft Status",
            "service": "minecraft",
            "address": MINECRAFT_PUBLIC_ADDRESS,
            "version": status.get("version", {}).get("name"),
            "protocol": status.get("version", {}).get("protocol"),
            "players": {
                "online": status.get("players", {}).get("online"),
                "max": status.get("players", {}).get("max"),
            },
            "motd": minecraft_motd_text(status.get("description")),
            "packetLength": packet_length,
            "packetId": packet_id,
            "latencyMs": round((time.monotonic() - started_at) * 1000),
            "checkedAt": utc_now(),
        }
    finally:
        if writer:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass


async def minecraft_health_payload() -> tuple[int, dict[str, Any]]:
    try:
        return 200, await asyncio.wait_for(minecraft_ping(), timeout=MINECRAFT_TIMEOUT_SECONDS + 1)
    except Exception as error:
        return 503, {
            "status": "offline",
            "app": "JackGPT Minecraft Status",
            "service": "minecraft",
            "address": MINECRAFT_PUBLIC_ADDRESS,
            "message": f"Minecraft status probe failed ({type(error).__name__}).",
            "checkedAt": utc_now(),
        }


async def check_market_api() -> dict[str, Any]:
    try:
        async with httpx.AsyncClient() as client:
            quote = await fetch_stooq_quote(client, "SPY")
        return {
            "status": quote.get("sourceStatus", "online"),
            "source": quote.get("source", "Stooq delayed quote CSV"),
            "message": "Market quote feed responded.",
        }
    except Exception as error:
        try:
            async with httpx.AsyncClient() as client:
                quote = await fetch_yahoo_chart(client, "SPY")
            if quote.get("chartPoints"):
                return {
                    "status": "online",
                    "source": "Yahoo Finance public chart endpoint",
                    "message": f"Stooq health probe failed ({type(error).__name__}); Yahoo chart fallback responded.",
                }
        except Exception as fallback_error:
            return {
                "status": "degraded",
                "source": "Stooq delayed quote CSV / Yahoo Finance public chart endpoint",
                "message": f"Market quote feed check failed ({type(error).__name__}); fallback failed ({type(fallback_error).__name__}).",
            }
        return {
            "status": "degraded",
            "source": "Stooq delayed quote CSV / Yahoo Finance public chart endpoint",
            "message": f"Market quote feed check failed ({type(error).__name__}).",
        }


async def check_ollama() -> dict[str, Any]:
    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(f"{OLLAMA_BASE_URL}/api/tags", timeout=3)
            response.raise_for_status()
            models = response.json().get("models", [])
        model_names = [item.get("name") for item in models if item.get("name")]
        return {
            "status": "online",
            "model": DEFAULT_MODEL,
            "message": "Ollama is reachable.",
            "availableModels": model_names[:6],
        }
    except Exception as error:
        return {
            "status": "degraded",
            "model": DEFAULT_MODEL,
            "message": f"Ollama check failed ({type(error).__name__}).",
        }


async def check_metasearch() -> dict[str, Any]:
    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(f"{SEARCH_BASE_URL}/", timeout=3)
            response.raise_for_status()
        return {
            "status": "online",
            "source": "private metasearch",
            "message": "private metasearch is reachable for optional chat web context.",
        }
    except Exception as error:
        return {
            "status": "degraded",
            "source": "private metasearch",
            "message": f"private metasearch check failed ({type(error).__name__}); chat will answer from loaded market data only.",
        }


@app.head("/health")
async def health_head() -> Response:
    return Response(status_code=200, headers={"cache-control": "no-store"})


@app.get("/health")
async def health() -> dict[str, Any]:
    market, ai, search = await asyncio.gather(check_market_api(), check_ollama(), check_metasearch())
    return {
        "status": "ok",
        "timestamp": utc_now(),
        "app": APP_NAME,
        "version": VERSION,
        "dependencies": {
            "backend": {"status": "online", "message": "API is serving read-only requests."},
            "marketApi": market,
            "ollama": ai,
            "webSearch": search,
        },
    }


@app.get("/api/status")
async def api_status() -> dict[str, Any]:
    return await health()


@app.head("/api/minecraft/health")
@app.get("/api/minecraft/health")
@app.head("/minecraft/health")
@app.get("/minecraft/health")
async def api_minecraft_health() -> JSONResponse:
    status_code, payload = await minecraft_health_payload()
    return JSONResponse(
        status_code=status_code,
        content=payload,
        headers={"cache-control": "no-store"},
    )


@app.get("/internal/metasearch/search")
async def internal_metasearch_search(
    request: Request,
    q: str = Query(..., min_length=1, max_length=180),
    language: str = Query("en"),
) -> dict[str, Any]:
    host = (request.headers.get("host") or "").lower()
    if "market.jackgpt.org" in host:
        raise HTTPException(status_code=404, detail="Not found")

    results, error_name = await duckduckgo_host_bridge_search(q, SEARCH_MAX_RESULTS)
    return {
        "query": q,
        "number_of_results": len(results),
        "results": results,
        "answers": [],
        "corrections": [],
        "infoboxes": [],
        "suggestions": [],
        "unresponsive_engines": [] if results else [["duckduckgo-host-bridge", error_name or "no results"]],
    }


@app.get("/api/analyze")
async def analyze(ticker: str = Query(..., min_length=1, max_length=12)) -> dict[str, Any]:
    normalized = normalize_ticker(ticker)
    try:
        quote = await market_snapshot(normalized)
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=404,
            detail=f"No public delayed quote is available for {normalized}. Try a listed US ticker such as AAPL, MSFT, NVDA, CVS, MCK, WM, SPY, or BRK.B.",
        ) from error

    (brief, ai), search = await asyncio.gather(research_brief(quote), check_metasearch())
    return {
        "app": APP_NAME,
        "generatedAt": utc_now(),
        "quote": quote,
        "brief": brief,
        "dependencies": {
            "backend": {"status": "online", "message": "API request completed."},
            "marketApi": {
                "status": quote.get("sourceStatus", "online"),
                "source": quote.get("source"),
                "message": quote.get("sourceNote"),
            },
            "ollama": ai,
            "webSearch": search,
        },
    }


@app.get("/api/news")
async def news(ticker: str = Query(..., min_length=1, max_length=12)) -> dict[str, Any]:
    normalized = normalize_ticker(ticker)
    try:
        quote = await market_snapshot(normalized)
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=404,
            detail=f"No public delayed quote is available for {normalized}, so news context could not be scoped.",
        ) from error

    news_context = await stock_news(quote)
    return {
        "app": APP_NAME,
        "generatedAt": utc_now(),
        "ticker": normalized,
        "companyName": quote.get("companyName"),
        "news": news_context,
        "dependencies": {
            "backend": {"status": "online", "message": "News endpoint completed."},
            "webSearch": {
                "status": news_context.get("status"),
                "source": "private metasearch",
                "message": news_context.get("message"),
            },
        },
    }


@app.post("/api/chat")
async def chat(request: Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except Exception as error:
        raise HTTPException(status_code=400, detail="Chat request must be JSON.") from error

    normalized = normalize_ticker(str(body.get("ticker") or ""))
    question = str(body.get("question") or "").strip()
    if not question:
        raise HTTPException(status_code=400, detail="Ask a question about the currently loaded ticker.")
    if len(question) > CHAT_MAX_CHARS:
        raise HTTPException(status_code=400, detail=f"Questions are limited to {CHAT_MAX_CHARS} characters.")

    quote = await market_snapshot(normalized)
    brief, brief_ai = await research_brief(quote)
    search_context = await metasearch_search(question, quote)
    try:
        answer, ai = await ollama_chat(question, quote, brief, search_context)
    except Exception as error:
        answer = fallback_chat_answer(question, quote, brief, search_context)
        ai = {
            "status": "degraded",
            "model": DEFAULT_MODEL,
            "message": f"Ollama chat failed; returned data-grounded fallback ({type(error).__name__}).",
        }

    return {
        "app": APP_NAME,
        "generatedAt": utc_now(),
        "ticker": normalized,
        "question": question,
        "answer": answer,
        "webSearch": search_context,
        "dependencies": {
            "backend": {"status": "online", "message": "Chat endpoint completed."},
            "marketApi": {
                "status": quote.get("sourceStatus", "online"),
                "source": quote.get("source"),
                "message": quote.get("sourceNote"),
            },
            "webSearch": {
                "status": search_context.get("status"),
                "source": "private metasearch",
                "message": search_context.get("message"),
            },
            "ollama": ai if ai.get("status") != "online" else brief_ai if brief_ai.get("status") == "degraded" else ai,
        },
    }


@app.get("/api/examples")
async def examples() -> dict[str, Any]:
    return {
        "tickers": ["NVDA", "MSFT", "AAPL", "CVS", "MCK", "WM", "JPM", "SPY", "BRK.B"],
        "message": "Example tickers use public delayed quote data and optional local AI summaries.",
    }


dist_dir = Path(__file__).resolve().parent.parent / "frontend_dist"
if dist_dir.exists():
    app.mount("/", StaticFiles(directory=dist_dir, html=True), name="frontend")
