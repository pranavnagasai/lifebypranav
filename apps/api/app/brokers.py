"""Read-only portfolio fetch from Zerodha Kite and Binance.

Each person saves their own keys in the app (encrypted, see keystore.py). The first account may
instead keep its keys in the server's .env. Nothing here can place an order or move money.
The Kite login token is held in memory and never written down: it expires each morning anyway.
"""
import hashlib
import hmac
import json
import logging
import re
import secrets
import time
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from math import prod
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from . import keystore
from .auth import User, require_session
from .config import Settings, settings

BINANCE = "https://api.binance.com"
KITE = "https://api.kite.trade"
KITE_LOGIN = "https://kite.zerodha.com/connect/login"
# The rate the Binance app itself shows rupees at. Public, but not a documented API, so there are fallbacks.
BINANCE_FIAT = "https://www.binance.com/bapi/asset/v1/public/asset-service/product/currency"
RUPEE_MARKET = "https://api.coindcx.com/exchange/ticker"  # public prices from an Indian exchange
# Wallets that are read one by one below. Anything else holding money is named in a warning.
COUNTED = {"Spot", "Funding", "Cross Margin", "Earn"}
FX = "https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR"
LOGIN_WINDOW = 10 * 60
# Any of these on a Binance key means it can do more than look.
UNSAFE = ("enableWithdrawals", "enableInternalTransfer", "permitsUniversalTransfer", "enableSpotAndMarginTrading",
          "enableMargin", "enableFutures", "enableVanillaOptions", "enablePortfolioMarginTrading", "enableFixApiTrade")

router = APIRouter(prefix="/api/brokers")
TRANSPORT: httpx.BaseTransport | None = None  # tests put a fake here
_kite: dict[str, dict] = {}  # per account: its Kite login, in memory only
KEY_FORMAT = re.compile(r"[A-Za-z0-9_-]{8,128}")
UNREADABLE = "Your saved keys can no longer be read. Enter them again."


class Keys(BaseSettings):
    model_config = SettingsConfigDict(env_file=Settings.model_config["env_file"], extra="ignore", env_ignore_empty=True)

    kite_api_key: str = ""
    kite_api_secret: SecretStr = SecretStr("")
    binance_api_key: SecretStr = SecretStr("")
    binance_api_secret: SecretStr = SecretStr("")
    usdt_inr: Decimal | None = None
    app_url: str = ""


def keys() -> Keys:
    """Read each time, so keys added to .env work without restarting the server."""
    return Keys()


def keys_for(user: User) -> tuple[Keys, set[str]]:
    """The keys this person's requests use, and which saved ones cannot be read."""
    k = keys()
    if not user.owner:  # the server's own keys belong to the first account and to nobody else
        k = k.model_copy(update=_pair("binance", "", "") | _pair("kite", "", ""))
    unreadable = set()
    for broker, pair in keystore.load(user.id).items():
        if pair is None:
            unreadable.add(broker)
        k = k.model_copy(update=_pair(broker, *(pair or ("", ""))))
    return k, unreadable


def _pair(broker: str, key: str, secret: str) -> dict:
    return {f"{broker}_api_key": key if broker == "kite" else SecretStr(key), f"{broker}_api_secret": SecretStr(secret)}


def _binance_ready(k: Keys) -> bool:
    return bool(k.binance_api_key.get_secret_value() and k.binance_api_secret.get_secret_value())


class BrokerError(Exception):
    def __init__(self, message: str, kind: str = ""):
        super().__init__(message)
        self.kind = kind


def _client() -> httpx.Client:
    return httpx.Client(transport=TRANSPORT, timeout=15)


def _call(client: httpx.Client, who: str, method: str, url: str, **kw):
    # Errors are rebuilt from scratch: the original would carry the signed URL.
    try:
        r = client.request(method, url, **kw)
        body = r.json()
    except (httpx.HTTPError, ValueError):
        raise BrokerError(f"Cannot reach {who} right now.") from None
    if r.status_code != 200:
        said = body if isinstance(body, dict) else {}
        message = str(said.get("msg") or said.get("message") or f"HTTP {r.status_code}")[:200]
        raise BrokerError(f"{who} said: {message}", str(said.get("error_type") or said.get("code") or ""))
    return body


def _num(value) -> Decimal:
    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError):
        return Decimal(0)


def _holding(symbol: str, name: str, asset_class: str, units: Decimal, price: Decimal,
             avg: Decimal | None = None, prev: Decimal | None = None) -> dict:
    return {"symbol": symbol, "name": name, "asset_class": asset_class, "units": float(units),
            "current_price": float(round(price, 8)), "avg_price": float(avg) if avg else None,
            "prev_price": float(round(prev, 8)) if prev else None}


# ---------- Binance ----------

def _signed(client: httpx.Client, k: Keys, method: str, path: str, **params):
    query = urlencode({**params, "recvWindow": 10000, "timestamp": int(time.time() * 1000)})
    sig = hmac.new(k.binance_api_secret.get_secret_value().encode(), query.encode(), hashlib.sha256).hexdigest()
    return _call(client, "Binance", method, f"{BINANCE}{path}?{query}&signature={sig}",
                 headers={"X-MBX-APIKEY": k.binance_api_key.get_secret_value()})


def _earn(client: httpx.Client, k: Keys, kind: str) -> list[dict]:
    rows: list[dict] = []
    for page in range(1, 11):
        body = _signed(client, k, "GET", f"/sapi/v1/simple-earn/{kind}/position", current=page, size=100)
        rows += body.get("rows") or []
        if len(rows) >= int(body.get("total") or 0):
            break
    return rows


def _route(asset: str, ticks: dict[str, Decimal]) -> tuple[str, ...] | None:
    """The markets that turn one unit of an asset into USDT."""
    if asset == "USDT":
        return ()
    if asset + "USDT" in ticks:
        return (asset + "USDT",)
    for via in ("BTC", "USDC"):
        if asset + via in ticks and via + "USDT" in ticks:
            return (asset + via, via + "USDT")
    return None


def _price_usdt(asset: str, ticks: dict[str, Decimal]) -> Decimal | None:
    route = _route(asset, ticks)
    return None if route is None else prod((ticks[s] for s in route), start=Decimal(1))


def _day_ratios(client: httpx.Client, symbols: set[str]) -> dict[str, Decimal]:
    """For each market, the price now divided by the price 24 hours ago."""
    ratios: dict[str, Decimal] = {}
    wanted = sorted(symbols)
    for i in range(0, len(wanted), 100):
        rows = _call(client, "Binance", "GET", f"{BINANCE}/api/v3/ticker/24hr",
                     params={"symbols": json.dumps(wanted[i:i + 100], separators=(",", ":")), "type": "MINI"})
        for r in rows:
            before = _num(r.get("openPrice"))
            if before > 0:
                ratios[r["symbol"]] = _num(r.get("lastPrice")) / before
    return ratios


def _usdt_inr(client: httpx.Client, k: Keys) -> tuple[Decimal, str]:
    """Rupees for one USDT: your own setting, else what the Binance app shows, so the totals agree."""
    if k.usdt_inr:
        return k.usdt_inr, f"1 USDT = ₹{k.usdt_inr} (your USDT_INR setting)"
    try:
        listed = _call(client, "Binance", "GET", BINANCE_FIAT)["data"]
        rate = next((_num(c.get("rate")) for c in listed if c.get("pair") == "INR_USD"), Decimal(0))
    except (BrokerError, KeyError, TypeError, AttributeError):
        rate = Decimal(0)
    if rate > 0:
        return rate, f"1 USDT = ₹{rate:.2f} (the rate the Binance app shows; Indian exchanges may pay more)"
    try:
        ticks = _call(client, "CoinDCX", "GET", RUPEE_MARKET)
        rate = next((_num(t.get("last_price")) for t in ticks if t.get("market") == "USDTINR"), Decimal(0))
    except (BrokerError, TypeError, AttributeError):
        rate = Decimal(0)
    if rate > 0:
        return rate.normalize(), f"1 USDT = ₹{rate:.2f} (Indian market price from CoinDCX, as Binance's rate could not be read)"
    fx = _call(client, "the exchange-rate service", "GET", FX)
    rate = _num(fx["rates"]["INR"])
    return rate, f"1 USDT = ₹{rate} (US dollar rate of {fx['date']}, as no rupee price for USDT could be read)"


def binance(client: httpx.Client, k: Keys) -> dict:
    if not _binance_ready(k):
        return {"status": "not_configured"}
    try:
        allowed = _signed(client, k, "GET", "/sapi/v1/account/apiRestrictions")
        if any(allowed.get(flag) for flag in UNSAFE):
            return {"status": "unsafe_key", "message": "This Binance key can trade or move money. "
                    "Make a new one with only “Enable Reading” ticked."}
        spot = _signed(client, k, "GET", "/api/v3/account", omitZeroBalances="true")["balances"]
        ticks = {t["symbol"]: _num(t["price"]) for t in _call(client, "Binance", "GET", f"{BINANCE}/api/v3/ticker/price")}

        missed: list[str] = []
        def optional(label, fetch):
            try:
                return fetch()
            except BrokerError:
                missed.append(label)
                return None

        funding = optional("funding wallet", lambda: _signed(client, k, "POST", "/sapi/v1/asset/get-funding-asset", needBtcValuation="true")) or []
        flexible = optional("flexible earn", lambda: _earn(client, k, "flexible"))
        locked = optional("locked earn", lambda: _earn(client, k, "locked")) or []
        margin = optional("cross margin", lambda: _signed(client, k, "GET", "/sapi/v1/margin/account")["userAssets"]) or []
        wallets = optional("wallet summary", lambda: _signed(client, k, "GET", "/sapi/v1/asset/wallet/balance", quoteAsset="USDT")) or []

        total: dict[str, Decimal] = {}
        def add(asset: str, amount: Decimal):
            total[asset] = total.get(asset, Decimal(0)) + amount

        earning = {row["asset"] for row in flexible or []}
        for b in spot:
            asset = b["asset"]
            if asset.startswith("LD") and asset[2:]:
                # LDxxx in the spot list mirrors a flexible-earn position: count it once.
                if asset[2:] in earning:
                    continue
                if flexible is None and _price_usdt(asset, ticks) is None:
                    asset = asset[2:]
            add(asset, _num(b["free"]) + _num(b["locked"]))
        # Stock tokens (EQ_GOOG and the like) have no market symbol; Binance's own valuation is used for those.
        valued: dict[str, Decimal] = {}
        stocks: dict[str, str] = {}
        for f in funding:
            units = sum((_num(f.get(x, 0)) for x in ("free", "locked", "freeze", "withdrawing")), Decimal(0))
            add(f["asset"], units)
            if units > 0 and _num(f.get("btcValuation", 0)) > 0:
                valued[f["asset"]] = _num(f["btcValuation"]) / units
            if f.get("stockTicker"):
                stocks[f["asset"]] = str(f["stockTicker"])
        for row in flexible or []:
            add(row["asset"], _num(row.get("totalAmount", 0)))
        for row in locked:
            add(row["asset"], _num(row.get("amount", 0)))
        for row in margin:
            add(row["asset"], _num(row.get("netAsset", 0)))  # what is held, less what is borrowed

        rate, rate_note = _usdt_inr(client, k)

        holdings, unpriced = [], []
        day = optional("24-hour changes", lambda: _day_ratios(client, {s for a, held in total.items() if held for s in _route(a, ticks) or ()})) or {}
        for asset, units in total.items():
            usdt = _price_usdt(asset, ticks)
            if usdt is None and asset in valued and "BTCUSDT" in ticks:
                usdt = valued[asset] * ticks["BTCUSDT"]
            if units == 0:
                continue
            if usdt is None:
                unpriced.append(asset)
            elif abs(units * usdt * rate) >= 1:
                name = stocks.get(asset, asset) + (" (borrowed)" if units < 0 else "")
                # The price a day ago, at today's rupee rate. Stock tokens have no market, so no figure.
                route = _route(asset, ticks)
                before = None
                if route is not None and all(s in day for s in route):
                    before = usdt * rate / prod((day[s] for s in route), start=Decimal(1))
                holdings.append(_holding(asset, name, "stock" if asset in stocks else "crypto", units, usdt * rate, prev=before))
        warnings = ([f"Not included, could not read: {', '.join(missed)}."] if missed else []) + \
                   ([f"No price found for {', '.join(sorted(unpriced))}."] if unpriced else [])
        other = sorted(str(w.get("walletName")) for w in wallets if w.get("walletName") not in COUNTED and _num(w.get("balance", 0)) >= Decimal("0.05"))
        if other:
            warnings.append(f"Not included, money in: {', '.join(other)}.")
        # Binance's own total for each wallet, in rupees at the same rate.
        by_wallet = [{"name": str(w["walletName"]), "value": float(round(_num(w.get("balance", 0)) * rate, 2))}
                     for w in wallets if _num(w.get("balance", 0)) * rate >= 1]
        return {"status": "ok", "holdings": holdings, "wallets": by_wallet, "note": rate_note, "warnings": warnings}
    except BrokerError as e:
        return {"status": "error", "message": str(e)}
    except (KeyError, TypeError, AttributeError):
        return {"status": "error", "message": "Binance sent something unexpected."}


# ---------- Zerodha Kite ----------

def _kite_headers(key: str, token: str | None = None) -> dict:
    return {"X-Kite-Version": "3", **({"Authorization": f"token {key}:{token}"} if token else {})}


def _kite_ready(k: Keys) -> bool:
    return bool(k.kite_api_key and k.kite_api_secret.get_secret_value())


def _stock(h: dict) -> dict | None:
    # Settled, bought but not yet settled, and pledged shares.
    units = sum((_num(h.get(x, 0)) for x in ("quantity", "t1_quantity", "collateral_quantity")), Decimal(0))
    if units <= 0:
        return None
    avg, close = _num(h.get("average_price", 0)), _num(h.get("close_price", 0))
    price = _num(h.get("last_price", 0)) or close or avg
    return _holding(h["tradingsymbol"], h["tradingsymbol"], "stock", units, price, avg, close)


def _fund(h: dict) -> dict | None:
    units = _num(h.get("quantity", 0))
    if units <= 0:
        return None
    avg = _num(h.get("average_price", 0))
    return _holding(h["tradingsymbol"], h.get("fund") or h["tradingsymbol"], "mf", units, _num(h.get("last_price", 0)) or avg, avg)


def kite(client: httpx.Client, k: Keys, user_id: str) -> dict:
    if not _kite_ready(k):
        return {"status": "not_configured"}
    login = _kite.get(user_id, {})
    token = login.get("token") if login.get("key") == k.kite_api_key else None
    if not token:
        return {"status": "login_required"}

    def get(path):
        return _call(client, "Kite", "GET", KITE + path, headers=_kite_headers(k.kite_api_key, token))["data"]

    try:
        holdings = [x for x in map(_stock, get("/portfolio/holdings")) if x]
        warnings = []
        try:
            holdings += [x for x in map(_fund, get("/mf/holdings")) if x]
        except BrokerError as e:
            if e.kind == "TokenException":
                raise
            warnings.append(f"Mutual funds not included. {e}")
        return {"status": "ok", "holdings": holdings, "warnings": warnings}
    except BrokerError as e:
        if e.kind == "TokenException":
            login["token"] = None
            return {"status": "login_required"}
        return {"status": "error", "message": str(e)}
    except (KeyError, TypeError, AttributeError):
        return {"status": "error", "message": "Kite sent something unexpected."}


# ---------- Routes ----------

@router.post("/portfolio")
def portfolio(user: User = Depends(require_session)):
    k, unreadable = keys_for(user)
    with _client() as client:
        feeds = {"kite": kite(client, k, user.id), "binance": binance(client, k)}
    for broker in unreadable:
        feeds[broker] = {"status": "not_configured", "message": UNREADABLE}
    return {**feeds, "fetched_at": datetime.now(timezone.utc).isoformat()}


def _key_status(user: User, request: Request) -> dict:
    """Where each set of keys comes from. Never the keys themselves."""
    k, _ = keys_for(user)
    saved = keystore.hints(user.id)
    scheme = "http" if settings.is_local else "https"
    out = {"can_store": keystore.available(),
           "callback": f"{scheme}://{request.headers.get('host', '')}/api/brokers/kite/callback"}
    for broker, ready in (("binance", _binance_ready(k)), ("kite", _kite_ready(k))):
        out[broker] = {"source": "app" if broker in saved else "server" if ready else None, "hint": saved.get(broker)}
    return out


class NewKeys(BaseModel):
    broker: str
    api_key: SecretStr
    api_secret: SecretStr


class Which(BaseModel):
    broker: str


@router.post("/keys")
def key_status(request: Request, user: User = Depends(require_session)):
    return _key_status(user, request)


@router.post("/keys/save")
def save_keys(body: NewKeys, request: Request, user: User = Depends(require_session)):
    api_key, api_secret = body.api_key.get_secret_value().strip(), body.api_secret.get_secret_value().strip()
    if body.broker not in keystore.BROKERS or not (KEY_FORMAT.fullmatch(api_key) and KEY_FORMAT.fullmatch(api_secret)):
        raise HTTPException(422, "Paste the API key and the API secret exactly as shown, with no spaces.")
    if not keystore.available():
        raise HTTPException(503, "The server needs KEYS_SECRET before it can store keys.")
    if body.broker == "binance":
        # Ask Binance what the key may do before keeping it.
        k = keys().model_copy(update=_pair("binance", api_key, api_secret))
        with _client() as client:
            try:
                allowed = _signed(client, k, "GET", "/sapi/v1/account/apiRestrictions")
            except BrokerError as e:
                raise HTTPException(422, f"Not saved. {e}") from None
        if any(allowed.get(flag) for flag in UNSAFE):
            raise HTTPException(422, "Not saved: this key can trade or move money. Make one with only “Enable Reading” ticked.")
    keystore.save(user.id, body.broker, api_key, api_secret)
    if body.broker == "kite":
        _kite.pop(user.id, None)
    return _key_status(user, request)


@router.post("/keys/remove")
def remove_keys(body: Which, request: Request, user: User = Depends(require_session)):
    keystore.remove(user.id, body.broker)
    if body.broker == "kite":
        _kite.pop(user.id, None)
    return _key_status(user, request)


@router.post("/kite/login")
def kite_login(user: User = Depends(require_session)):
    k, _ = keys_for(user)
    if not _kite_ready(k):
        raise HTTPException(400, "Add your Kite API key and secret first.")
    state = secrets.token_urlsafe(24)
    _kite.setdefault(user.id, {}).update(started=time.monotonic(), state=state, user=user)
    # Kite adds redirect_params to the callback address, which says whose login is coming back.
    return {"url": f"{KITE_LOGIN}?{urlencode({'v': '3', 'api_key': k.kite_api_key, 'redirect_params': urlencode({'state': state})})}"}


@router.get("/kite/callback")
def kite_callback(request_token: str = "", status: str = "", state: str = ""):
    """Kite sends the browser here after login. It carries no session, so it only
    works if a signed-in app asked to connect in the last few minutes, and only once."""
    now = time.monotonic()
    waiting = [x for x in list(_kite.values()) if x.get("started") is not None and now - x["started"] <= LOGIN_WINDOW]
    if state:
        login = next((x for x in waiting if hmac.compare_digest(x["state"].encode(), state.encode())), None)
    else:  # without the state, only an unambiguous login; another account's secret would fail anyway
        login = waiting[0] if len(waiting) == 1 else None
    if login is None:
        raise HTTPException(403, "Start the Kite login from the app.")
    login["started"] = None
    k, _ = keys_for(login["user"])
    if not _kite_ready(k):
        raise HTTPException(403, "Start the Kite login from the app.")
    back = (k.app_url or settings.origins[0]).rstrip("/") + "/finances/?kite="
    if status != "success" or not request_token or len(request_token) > 200:
        return RedirectResponse(back + "failed", 303)
    checksum = hashlib.sha256((k.kite_api_key + request_token + k.kite_api_secret.get_secret_value()).encode()).hexdigest()
    try:
        with _client() as client:
            body = _call(client, "Kite", "POST", f"{KITE}/session/token", headers=_kite_headers(k.kite_api_key),
                         data={"api_key": k.kite_api_key, "request_token": request_token, "checksum": checksum})
        login.update(token=body["data"]["access_token"], key=k.kite_api_key)
    except (BrokerError, KeyError, TypeError):
        logging.getLogger("uvicorn.error").warning("Kite login failed.")
        return RedirectResponse(back + "failed", 303)
    return RedirectResponse(back + "connected", 303)


class _HideLoginToken(logging.Filter):
    """Keeps the one-time login token out of the access log."""
    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) > 2 and str(args[2]).startswith("/api/brokers/kite/callback"):
            record.args = (*args[:2], "/api/brokers/kite/callback", *args[3:])
        return True


logging.getLogger("uvicorn.access").addFilter(_HideLoginToken())
