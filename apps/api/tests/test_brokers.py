import hashlib
import hmac
import json
from urllib.parse import parse_qs, urlencode

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import text as sql

from app import brokers
from app.config import settings
from app.db import engine

KEYS = dict(kite_api_key="kk", kite_api_secret="ks", binance_api_key="bk", binance_api_secret="bs", usdt_inr=None, app_url="")


class Fake:
    """Stands in for Binance, Kite and the rate service."""
    def __init__(self):
        self.restrictions = {"enableReading": True}
        self.kite_expired = False
        self.funding_extra: list[dict] = []
        self.rupee_market_down = False
        self.binance_rate_down = False
        self.margin: list[dict] = []
        self.wallets: list[dict] = []
        self.seen: list[httpx.Request] = []

    def __call__(self, r: httpx.Request) -> httpx.Response:
        self.seen.append(r)
        path, host = r.url.path, r.url.host
        if host == "www.binance.com":
            if self.binance_rate_down:
                return httpx.Response(503, json={})
            return httpx.Response(200, json={"data": [{"pair": "EUR_USD", "rate": 1}, {"pair": "INR_USD", "rate": 90}]})
        if path == "/sapi/v1/margin/account":
            return httpx.Response(200, json={"userAssets": self.margin})
        if path == "/sapi/v1/asset/wallet/balance":
            return httpx.Response(200, json=self.wallets)
        if host == "api.coindcx.com":
            if self.rupee_market_down:
                return httpx.Response(503, json={})
            return httpx.Response(200, json=[{"market": "BTCINR", "last_price": "1"}, {"market": "USDTINR", "last_price": "95.0000"}])
        if host == "api.frankfurter.dev":
            return httpx.Response(200, json={"date": "2026-12-24", "rates": {"INR": 80}})
        if host == "api.kite.trade":
            if path == "/session/token":
                return httpx.Response(200, json={"status": "success", "data": {"access_token": "at"}})
            if self.kite_expired:
                return httpx.Response(403, json={"status": "error", "message": "Token is invalid", "error_type": "TokenException"})
            if path == "/portfolio/holdings":
                return httpx.Response(200, json={"status": "success", "data": [
                    {"tradingsymbol": "INFY", "quantity": 2, "t1_quantity": 1, "collateral_quantity": 0, "average_price": 100, "last_price": 150, "close_price": 140},
                    {"tradingsymbol": "SOLD", "quantity": 0, "average_price": 5, "last_price": 6}]})
            return httpx.Response(200, json={"status": "success", "data": [
                {"tradingsymbol": "INF1", "fund": "Flexi Cap", "quantity": 10.5, "average_price": 20, "last_price": 30}]})
        if path == "/sapi/v1/account/apiRestrictions":
            return httpx.Response(200, json=self.restrictions)
        if path == "/api/v3/account":
            return httpx.Response(200, json={"balances": [
                {"asset": "BTC", "free": "0.5", "locked": "0"}, {"asset": "LDETH", "free": "2", "locked": "0"},
                {"asset": "LDO", "free": "3", "locked": "0"}, {"asset": "ZZZ", "free": "1", "locked": "0"}]})
        if path == "/api/v3/ticker/24hr":
            opened = {"BTCUSDT": ("80", "100"), "ETHUSDT": ("10", "10")}
            asked = json.loads(r.url.params["symbols"])
            if "DEADUSDT" in asked:
                return httpx.Response(400, json={"code": -1121, "msg": "Invalid symbol."})
            return httpx.Response(200, json=[{"symbol": s, "openPrice": opened[s][0], "lastPrice": opened[s][1]} for s in asked if s in opened])
        if path == "/api/v3/ticker/price":
            return httpx.Response(200, json=[{"symbol": "DEADUSDT", "price": "1"}, {"symbol": "BTCUSDT", "price": "100"}, {"symbol": "ETHUSDT", "price": "10"}, {"symbol": "LDOUSDT", "price": "1"}])
        if path == "/sapi/v1/asset/get-funding-asset":
            return httpx.Response(200, json=[{"asset": "USDT", "free": "5", "locked": "0", "freeze": "0", "withdrawing": "0"}, *self.funding_extra])
        if path == "/sapi/v1/simple-earn/flexible/position":
            return httpx.Response(200, json={"rows": [{"asset": "ETH", "totalAmount": "2"}], "total": 1})
        return httpx.Response(400, json={"code": -2015, "msg": "Not allowed."})


@pytest.fixture
def fake(monkeypatch):
    f = Fake()
    monkeypatch.setattr(brokers, "TRANSPORT", httpx.MockTransport(f))
    monkeypatch.setattr(brokers, "keys", lambda: brokers.Keys(_env_file=None, **{k: v for k, v in KEYS.items() if v is not None}))
    brokers._kite.clear()
    return f


def fetch(api):
    r = api.post("/api/brokers/portfolio", json={})
    assert r.status_code == 200, r.text
    return r.json()


def test_needs_sign_in(anon, fake):
    assert anon.post("/api/brokers/portfolio", json={}).status_code == 401
    assert anon.post("/api/brokers/kite/login", json={}).status_code == 401
    assert not fake.seen


def test_binance_values_each_coin_once_in_rupees(api, fake):
    b = fetch(api)["binance"]
    held = {h["symbol"]: (h["units"], h["current_price"]) for h in b["holdings"]}
    # ETH is in flexible earn: its LDETH mirror is skipped. LDO is a real coin, not an earn mirror.
    assert held == {"BTC": (0.5, 9000.0), "LDO": (3.0, 90.0), "USDT": (5.0, 90.0), "ETH": (2.0, 900.0)}
    assert b["warnings"] == ["Not included, could not read: locked earn.", "No price found for ZZZ."]
    assert b["note"] == "1 USDT = ₹90.00 (the rate the Binance app shows; Indian exchanges may pay more)"


def test_binance_counts_cross_margin_and_names_other_wallets(api, fake):
    fake.margin = [{"asset": "BTC", "netAsset": "0.5"}, {"asset": "LDO", "netAsset": "-10"}]
    fake.wallets = [{"walletName": "Cross Margin", "balance": "50"}, {"walletName": "USDⓈ-M Futures", "balance": "7"}, {"walletName": "Trading Bots", "balance": "0"}]
    b = fetch(api)["binance"]
    held = {h["name"]: h["units"] for h in b["holdings"]}
    assert held["BTC"] == 1.0
    assert held["LDO (borrowed)"] == -7.0
    assert b["warnings"][-1] == "Not included, money in: USDⓈ-M Futures."
    assert b["wallets"] == [{"name": "Cross Margin", "value": 4500.0}, {"name": "USDⓈ-M Futures", "value": 630.0}]


def test_binance_rate_falls_back_to_the_indian_market_then_the_dollar(api, fake):
    fake.binance_rate_down = True
    b = fetch(api)["binance"]
    assert [h["current_price"] for h in b["holdings"] if h["symbol"] == "USDT"] == [95.0]
    assert "CoinDCX" in b["note"]
    fake.rupee_market_down = True
    b = fetch(api)["binance"]
    assert [h["current_price"] for h in b["holdings"] if h["symbol"] == "USDT"] == [80.0]
    assert "US dollar rate of 2026-12-24" in b["note"]


def test_binance_stock_tokens_use_binances_own_valuation(api, fake):
    fake.funding_extra = [{"asset": "EQ_GOOG", "stockTicker": "GOOG", "free": "4", "locked": "0", "freeze": "0", "withdrawing": "0", "btcValuation": "8"}]
    b = fetch(api)["binance"]
    goog = [h for h in b["holdings"] if h["symbol"] == "EQ_GOOG"][0]
    # 8 BTC at 100 USDT for 4 units, at 90 rupees each.
    assert (goog["name"], goog["asset_class"], goog["units"], goog["current_price"]) == ("GOOG", "stock", 4.0, 18000.0)
    assert not any("EQ_GOOG" in w for w in b["warnings"])
    query = [r for r in fake.seen if r.url.path == "/sapi/v1/asset/get-funding-asset"][0].url.query.decode()
    assert "needBtcValuation=true" in query


def test_binance_gives_the_price_a_day_ago(api, fake):
    held = {h["symbol"]: h["prev_price"] for h in fetch(api)["binance"]["holdings"]}
    # BTC rose from 80 to 100, ETH did not move, USDT is the yardstick, and LDO has no day-old price.
    assert held == {"BTC": 7200.0, "ETH": 900.0, "USDT": 90.0, "LDO": None}


def test_coins_you_hold_none_of_are_not_asked_about(api, fake):
    # The margin wallet lists every coin. A dead market among the empty ones must not break the day figures.
    fake.margin = [{"asset": "DEAD", "netAsset": "0"}]
    b = fetch(api)["binance"]
    assert [h["prev_price"] for h in b["holdings"] if h["symbol"] == "BTC"] == [7200.0]
    assert "24-hour" not in str(b["warnings"])


def test_binance_signs_requests_and_never_returns_the_secret(api, fake):
    out = str(fetch(api))
    signed = [r for r in fake.seen if r.url.path == "/api/v3/account"][0]
    query = {k: v[0] for k, v in parse_qs(signed.url.query.decode()).items()}
    sig = query.pop("signature")
    assert sig == hmac.new(b"bs", urlencode(query).encode(), hashlib.sha256).hexdigest()
    assert signed.headers["X-MBX-APIKEY"] == "bk"
    assert sig not in out


@pytest.mark.parametrize("flag", ["enableWithdrawals", "enableSpotAndMarginTrading", "enableFutures"])
def test_binance_key_that_can_move_money_is_refused(api, fake, flag):
    fake.restrictions[flag] = True
    assert fetch(api)["binance"]["status"] == "unsafe_key"
    assert not [r for r in fake.seen if r.url.path == "/api/v3/account"]


def test_kite_login_round_trip(api, anon, fake):
    assert fetch(api)["kite"] == {"status": "login_required"}
    url = api.post("/api/brokers/kite/login", json={}).json()["url"]
    assert url.startswith("https://kite.zerodha.com/connect/login?v=3&api_key=kk&redirect_params=state%3D")
    r = api.get("/api/brokers/kite/callback?request_token=rt&status=success", follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "http://localhost:3000/finances/?kite=connected"
    sent = parse_qs([x for x in fake.seen if x.url.path == "/session/token"][0].content.decode())
    assert sent["checksum"] == [hashlib.sha256(b"kkrtks").hexdigest()]
    k = fetch(api)["kite"]
    held = {h["name"]: h for h in k["holdings"]}
    assert set(held) == {"INFY", "Flexi Cap"}
    assert (held["INFY"]["units"], held["INFY"]["current_price"], held["INFY"]["prev_price"]) == (3.0, 150.0, 140.0)
    assert held["Flexi Cap"]["asset_class"] == "mf"

    fake.kite_expired = True
    assert fetch(api)["kite"] == {"status": "login_required"}
    assert [x["token"] for x in brokers._kite.values()] == [None]


def test_kite_callback_only_after_the_app_asked_and_only_once(api, fake):
    path = "/api/brokers/kite/callback?request_token=rt&status=success"
    assert api.get(path).status_code == 403
    api.post("/api/brokers/kite/login", json={})
    assert api.get(path, follow_redirects=False).status_code == 303
    assert api.get(path).status_code == 403
    api.post("/api/brokers/kite/login", json={})
    next(iter(brokers._kite.values()))["started"] -= brokers.LOGIN_WINDOW + 1
    assert api.get(path).status_code == 403


def test_nothing_is_called_without_keys(api, fake, monkeypatch):
    monkeypatch.setattr(brokers, "keys", lambda: brokers.Keys(_env_file=None, kite_api_key="", kite_api_secret="", binance_api_key="", binance_api_secret=""))
    out = fetch(api)
    assert out["kite"] == out["binance"] == {"status": "not_configured"}
    assert api.post("/api/brokers/kite/login", json={}).status_code == 400
    assert not fake.seen


def friend(api):
    """Signs in as a second person on the same client."""
    api.cookies.clear()
    assert api.post("/api/auth/signup", json={"email": "friend@example.com", "password": "password-123",
                                              "invite_code": "test-passcode-123", "client": "web"}).status_code == 200


def save(api, broker="binance", key="friendkey0001", secret="friendsecret0001"):
    return api.post("/api/brokers/keys/save", json={"broker": broker, "api_key": key, "api_secret": secret})


def test_a_second_person_never_uses_the_server_keys(api, fake):
    friend(api)
    body = fetch(api)
    assert body["binance"] == body["kite"] == {"status": "not_configured"}
    assert api.post("/api/brokers/kite/login", json={}).status_code == 400
    status = api.post("/api/brokers/keys", json={}).json()
    assert status["binance"] == status["kite"] == {"source": None, "hint": None}
    assert not fake.seen


def test_saved_keys_are_encrypted_used_only_by_their_owner_and_never_returned(api, fake):
    owner = dict(api.cookies)
    friend(api)
    r = save(api)
    assert r.status_code == 200, r.text
    assert r.json()["binance"] == {"source": "app", "hint": "0001"} and "friendsecret" not in r.text and "friendkey0001" not in r.text
    with engine.connect() as c:
        [row] = c.execute(sql("SELECT secret, hint FROM broker_keys")).all()
    assert "friendkey" not in row.secret and "friendsecret" not in row.secret

    fake.seen.clear()
    assert fetch(api)["binance"]["status"] == "ok"
    assert {x.headers["x-mbx-apikey"] for x in fake.seen if "x-mbx-apikey" in x.headers} == {"friendkey0001"}
    api.cookies.clear()
    api.cookies.update(owner)
    fake.seen.clear()
    fetch(api)
    assert {x.headers["x-mbx-apikey"] for x in fake.seen if "x-mbx-apikey" in x.headers} == {"bk"}
    assert api.post("/api/brokers/keys", json={}).json()["binance"] == {"source": "server", "hint": None}


def test_a_copied_row_does_not_work_for_another_account(api, fake):
    friend(api)
    save(api)
    with engine.begin() as c:
        c.execute(sql("UPDATE broker_keys SET user_id = (SELECT id FROM users WHERE schema_name = 'public')"))
    api.cookies.clear()
    api.post("/api/auth/login", json={"email": "owner@example.com", "password": "owner-password", "client": "web"})
    assert "can no longer be read" in fetch(api)["binance"]["message"]


def test_keys_are_checked_before_they_are_kept(api, fake):
    assert save(api, key="has space in it").status_code == 422
    assert save(api, broker="other").status_code == 422
    fake.restrictions = {"enableReading": True, "enableWithdrawals": True}
    r = save(api)
    assert r.status_code == 422 and "move money" in r.json()["detail"]
    assert api.post("/api/brokers/keys", json={}).json()["binance"]["source"] == "server"


def test_keys_need_the_server_secret_and_can_be_removed(api, fake, monkeypatch):
    friend(api)
    with monkeypatch.context() as m:
        m.setattr(settings, "keys_secret", SecretStr(""))
        assert save(api).status_code == 503
    assert save(api).status_code == 200
    r = api.post("/api/brokers/keys/remove", json={"broker": "binance"})
    assert r.json()["binance"] == {"source": None, "hint": None}


def test_two_people_log_in_to_kite_at_the_same_time(api, anon, fake):
    def state(url):
        return parse_qs(parse_qs(url.split("?")[1])["redirect_params"][0])["state"][0]
    owner = dict(api.cookies)
    first = state(api.post("/api/brokers/kite/login", json={}).json()["url"])
    friend(api)
    assert save(api, "kite", "friendkite000001", "friendkitesecret").status_code == 200
    second = state(api.post("/api/brokers/kite/login", json={}).json()["url"])
    path = "/api/brokers/kite/callback?request_token=rt&status=success"
    assert api.get(path).status_code == 403  # two are waiting and it does not say whose
    assert api.get(path + "&state=guess").status_code == 403
    fake.seen.clear()
    assert api.get(path + "&state=" + second, follow_redirects=False).status_code == 303
    sent = parse_qs(fake.seen[-1].content.decode())
    assert sent["checksum"] == [hashlib.sha256(b"friendkite000001rtfriendkitesecret").hexdigest()]
    assert fetch(api)["kite"]["status"] == "ok"
    api.cookies.clear()
    api.cookies.update(owner)
    assert fetch(api)["kite"] == {"status": "login_required"}  # the friend's login is not the owner's
    assert api.get(path + "&state=" + first, follow_redirects=False).status_code == 303
