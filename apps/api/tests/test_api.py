import io
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from uuid import uuid4

from msoffcrypto.format.ooxml import OOXMLFile
import openpyxl
import pytest
from sqlalchemy import text as sql

from app.classify import category, flow, looks_like_own_transfer, merchant
from app.db import engine
from app.parser import bank_ref
from app.tenancy import TABLES

HEAD = {"AXIS": ["Name :- ASHA RAO KUMAR", "IFSC Code :- UTIB0001234", "Statement of Axis Account No - 912345678901234 for the period"],
        "SBI": ["Account Name : ASHA RAO KUMAR", "IFS Code : SBIN0001234", "Account Number : 00000012345678901"]}
COLS = {"AXIS": ["SRL NO", "Tran Date", "CHQNO", "PARTICULARS", "DR", "CR", "BAL", "SOL"],
        "SBI": ["Txn Date", "Value Date", "Description", "Ref No./Cheque No.", "Debit", "Credit", "Balance"]}


def grid(bank, rows, opening=50000):
    """rows: (date, narration, signed amount)"""
    out, bal = [[h] for h in HEAD[bank]] + [COLS[bank]], Decimal(opening)
    for i, (d, n, a) in enumerate(rows):
        a = Decimal(str(a)); bal += a
        dr, cr = (f"{-a:.2f}", "") if a < 0 else ("", f"{a:.2f}")
        out.append([str(i), d, "", n, dr, cr, f"{bal:.2f}", "1"] if bank == "AXIS" else [d, d, n, "", dr, cr, f"{bal:.2f}"])
    return out


def tsv(*a, **k):
    return "\n".join("\t".join(r) for r in grid(*a, **k)).encode()


def xlsx(*a, **k):
    wb = openpyxl.Workbook()
    for r in grid(*a, **k):
        wb.active.append(r)
    b = io.BytesIO(); wb.save(b)
    return b.getvalue()


def preview(api, data, **form):
    return api.post("/api/statements/preview", files={"file": ("s.xls", data)}, data=form)


def load(api, data, include=(), edits=None, **more):
    p = preview(api, data)
    assert p.status_code == 200, p.text
    r = api.post(f"/api/statements/{p.json()['importId']}/commit", json={"include": list(include), "edits": edits or {}, **more})
    assert r.status_code == 200, r.text
    return r.json()


def state(api):
    ch = api.post("/api/sync", json={"cursor": 0, "mutations": []}).json()["changes"]
    return ch.get("transactions", []), [l for l in ch.get("transaction_links", []) if not l["deleted_at"]]


def push(api, table, op, row, **fields):
    return api.post("/api/sync", json={"cursor": 0, "mutations": [
        {"id": str(uuid4()), "table": table, "rowId": row, "op": op, "fields": fields}]}).json()


SPEND = [("01-12-2026", "UPI/P2M/111111111111/SWIGGY/Sent u/YES BANK", -480),
         ("02-12-2026", "UPI/P2M/111111111112/ZEPTO/Sent u/YES BANK", -20),
         ("02-12-2026", "UPI/P2M/111111111113/ZEPTO/Sent u/YES BANK", -20),
         ("03-12-2026", "Service Chrgs Incl GST", -118), ("03-12-2026", "Service Chrgs Incl GST", -118),
         ("05-12-2026", "Rev.of Service Chrgs", 100)]


def test_same_file_twice_adds_once(api):
    assert load(api, tsv("AXIS", SPEND))["added"] == 6
    p = preview(api, tsv("AXIS", SPEND)).json()
    assert p["alreadyImportedOn"] and p["new"] == [] and p["duplicates"] == 6
    assert load(api, tsv("AXIS", SPEND))["added"] == 0
    assert len(state(api)[0]) == 6


def test_same_month_other_format_and_wording(api):
    load(api, tsv("AXIS", SPEND))
    other = [(d, n.replace("Sent u/YES BANK", "Se").replace("Chrgs", "Charges"), a) for d, n, a in SPEND]
    assert load(api, xlsx("AXIS", other)) == {"added": 0, "deleted": 0, "restored": 0, "duplicates": 6, "skipped": 0, "transfersLinked": 0, "transfersToConfirm": 0, "matched": 0}


@pytest.mark.parametrize("order", [(0, 1), (1, 0)])
def test_overlapping_periods(api, order):
    # Second statement starts on 2 Dec, so its opening balance is 49,520.
    files = [tsv("AXIS", SPEND[:5]), tsv("AXIS", SPEND[1:], opening=49520)]
    for i in order:
        load(api, files[i])
    assert len(state(api)[0]) == 6


def test_two_commits_at_once(api):
    ids = [preview(api, tsv("AXIS", SPEND)).json()["importId"] for _ in range(2)]
    with ThreadPoolExecutor(2) as ex:
        rs = list(ex.map(lambda i: api.post(f"/api/statements/{i}/commit", json={}), ids))
    assert sorted(r.status_code for r in rs) in ([200, 200], [200, 404])
    assert len(state(api)[0]) == 6


def test_deleted_row_stays_deleted_and_notes_survive(api):
    load(api, tsv("AXIS", SPEND))
    a, b = state(api)[0][:2]
    push(api, "transactions", "delete", a["id"])
    push(api, "transactions", "update", b["id"], user_note="milk")
    assert load(api, tsv("AXIS", SPEND))["added"] == 0
    rows = {r["id"]: r for r in state(api)[0]}
    assert rows[a["id"]]["deleted_at"] and rows[b["id"]]["user_note"] == "milk"


def test_conflicting_row_is_asked_about(api):
    load(api, tsv("AXIS", [SPEND[0]]))
    clash = tsv("AXIS", [("01-12-2026", "Something else", -480)], opening=900)
    p = preview(api, clash).json()
    assert p["new"] == [] and len(p["uncertain"]) == 1
    assert load(api, clash)["added"] == 0
    # choosing it later still works
    clash2 = clash + b"\n"
    assert load(api, clash2, include=[0])["added"] == 1


OUT = ("30-11-2026", "UPI/P2A/222222222222/ASHA RAO KUM/Sent u/State Bank Of India", -10000)
IN = ("01-12-2026", "BY TRANSFER-UPI/CR/222222222222/ASHA/UTIB/x--", 10000)


@pytest.mark.parametrize("first", ["AXIS", "SBI"])
def test_transfer_links_by_reference_in_either_order(api, first):
    files = {"AXIS": tsv("AXIS", [OUT, SPEND[0]]), "SBI": tsv("SBI", [IN])}
    load(api, files.pop(first))
    assert load(api, files.popitem()[1])["transfersLinked"] == 1
    links = state(api)[1]
    assert len(links) == 1 and links[0]["status"] == "auto" and links[0]["out_tx_id"] and links[0]["in_tx_id"]


def test_transfer_without_other_side_is_only_suggested(api):
    assert load(api, tsv("AXIS", [OUT]))["transfersToConfirm"] == 1
    assert state(api)[1][0]["status"] == "suggested"


def test_equal_amount_is_suggested_and_rejection_sticks(api):
    load(api, tsv("AXIS", [("01-12-2026", "UPI/P2A/333333333333/RAVI/Sent u/HDFC BANK", -5000)]))
    load(api, tsv("SBI", [("01-12-2026", "CASH DEPOSIT SELF", 5000)]))
    [l] = state(api)[1]
    assert l["status"] == "suggested"
    push(api, "transaction_links", "update", l["id"], status="rejected")
    load(api, tsv("SBI", [("01-12-2026", "CASH DEPOSIT SELF", 5000), ("02-12-2026", "x", 7)]))
    assert [x["status"] for x in state(api)[1]] == ["rejected"]


def test_two_equal_transfers_same_day_pair_one_to_one(api):
    n = "NEFT TRANSFER"
    load(api, tsv("AXIS", [("01-12-2026", n, -700), ("01-12-2026", n, -700)]))
    load(api, tsv("SBI", [("01-12-2026", n, 700), ("01-12-2026", n, 700)]))
    links = state(api)[1]
    assert len(links) == 2 and len({l["out_tx_id"] for l in links}) == 2 and len({l["in_tx_id"] for l in links}) == 2


def test_bad_files(api):
    broken = tsv("AXIS", SPEND).replace(b"49500.00", b"49501.00")
    assert preview(api, broken).json()["detail"]["code"] == "balance_mismatch"
    assert preview(api, b"%PDF-1.7").json()["detail"]["code"] == "unsupported"
    assert preview(api, b"PK\x03\x04junk").json()["detail"]["code"] == "unreadable"
    assert preview(api, b"hello").json()["detail"]["code"] == "no_table"
    assert preview(api, b"a" * (10 * 1024 * 1024 + 1)).status_code in (413, 422)


def test_newest_first_statement(api):
    g = grid("SBI", [(d, n, a) for d, n, a in SPEND])
    data = "\n".join("\t".join(r) for r in g[:4] + g[:3:-1]).encode()
    assert load(api, data)["added"] == 6


def test_encrypted_workbook(api):
    out = io.BytesIO()
    OOXMLFile(io.BytesIO(xlsx("SBI", SPEND))).encrypt("pw-for-test", out)
    data = out.getvalue()
    assert preview(api, data).json()["detail"]["code"] == "needs_password"
    assert preview(api, data, password="nope").json()["detail"]["code"] == "wrong_password"
    assert len(preview(api, data, password="pw-for-test").json()["new"]) == 6


def test_classification():
    assert flow("debit", "ATM-CASH") == flow("debit", "UPI/ZERODHA") == "expense"
    assert flow("credit", "Rev.of  No Sal Credit Chrgs") == "refund" and flow("credit", "NEFT/X") == "income"
    assert merchant("ECOM PUR/ZEPTONOW/MUMBAI") == "Zeptonow"
    assert bank_ref("UPI/P2M/111111111111/X") == "111111111111" and bank_ref("CARD 9999XXXXXXXX9999") is None
    assert looks_like_own_transfer(OUT[1], "ASHA RAO KUMAR")
    assert not looks_like_own_transfer("UPI/P2A/222222222222/RAVI KUMAR/x/SBI", "ASHA RAO KUMAR")


# --- sync and auth ---

def test_sync_is_idempotent_and_merges_fields(api):
    row, mid = str(uuid4()), str(uuid4())
    m = {"id": mid, "table": "planner_items", "rowId": row, "op": "upsert",
         "fields": {"title": "Gym", "scheduled_date": "2026-12-29", "scheduled_time": "07:00", "duration_min": 45}}
    a = api.post("/api/sync", json={"cursor": 0, "mutations": [m]}).json()
    push(api, "planner_items", "update", row, is_done=True)
    b = api.post("/api/sync", json={"cursor": a["cursor"], "mutations": [m]}).json()  # resend
    [r] = b["changes"]["planner_items"]
    assert r["is_done"] and r["title"] == "Gym" and r["scheduled_time"] == "07:00"
    assert api.post("/api/sync", json={"cursor": b["cursor"], "mutations": []}).json()["changes"] == {}


def test_bad_mutation_does_not_block_others(api):
    good = str(uuid4())
    r = api.post("/api/sync", json={"cursor": 0, "mutations": [
        {"id": str(uuid4()), "table": "planner_items", "rowId": str(uuid4()), "op": "upsert", "fields": {"title": "x", "duration_min": -1}},
        {"id": str(uuid4()), "table": "sessions", "rowId": str(uuid4()), "op": "delete"},
        {"id": str(uuid4()), "table": "notes", "rowId": str(uuid4()), "op": "upsert", "fields": {"title; DROP TABLE notes": "x"}},
        {"id": str(uuid4()), "table": "planner_items", "rowId": good, "op": "upsert", "fields": {"title": "ok"}}]}).json()
    assert [x["status"] for x in r["results"]] == ["rejected"] * 3 + ["ok"]
    assert [x["id"] for x in r["changes"]["planner_items"]] == [good]


def test_bank_fields_are_read_only(api):
    load(api, tsv("AXIS", SPEND))
    t = state(api)[0][0]
    assert push(api, "transactions", "update", t["id"], amount="1")["results"][0]["status"] == "rejected"
    push(api, "transactions", "upsert", t["id"], account_id=t["account_id"], tx_date="2026-01-01", direction="debit",
         amount="1", raw_narration="x", flow="expense")
    after = next(r for r in state(api)[0] if r["id"] == t["id"])
    assert after["amount"] == t["amount"] and after["source"] == "statement"


def signup(client, email, **more):
    body = {"email": email, "password": "password-123", "invite_code": "test-passcode-123", "client": "web", **more}
    return client.post("/api/auth/signup", json=body)


def nothing():
    return {"cursor": 0, "mutations": []}


def test_auth(anon):
    assert anon.post("/api/sync", json=nothing()).status_code == 401
    assert anon.post("/api/statements/preview", files={"file": b"x"}).status_code == 401
    assert anon.post("/api/auth/status").json() == {"any": False, "open": True}
    assert signup(anon, "a@example.com", invite_code="guess").status_code == 403
    assert signup(anon, "not-an-email").status_code == 422
    assert signup(anon, "a@example.com", password="short").status_code == 422
    assert anon.post("/api/auth/signup", json={}, headers={"Origin": "https://evil.example"}).status_code in (403, 422)
    r = signup(anon, " A@Example.com ")
    assert r.json()["user"] == {"id": r.json()["user"]["id"], "email": "a@example.com", "owner": True}
    assert "HttpOnly" in r.headers["set-cookie"] and "token" not in r.json()
    assert signup(anon, "a@example.com").status_code == 409
    assert anon.post("/api/sync", json=nothing(), headers={"Origin": "https://evil.example"}).status_code == 403
    assert anon.post("/api/auth/logout").status_code == 200
    assert anon.post("/api/sync", json=nothing()).status_code == 401
    ok = {"email": "a@example.com", "password": "password-123", "client": "android"}
    tok = anon.post("/api/auth/login", json=ok).json()["token"]
    assert anon.post("/api/sync", json=nothing(), headers={"Authorization": f"Bearer {tok}"}).status_code == 200
    for _ in range(5):
        assert anon.post("/api/auth/login", json={**ok, "password": "wrong"}).status_code == 401
    assert anon.post("/api/auth/login", json=ok).status_code == 429
    # One person's wrong guesses do not lock the others out.
    assert anon.post("/api/auth/login", json={**ok, "email": "b@example.com"}).status_code == 401


def test_passwords_are_not_stored_readably(api):
    with engine.connect() as c:
        stored = c.execute(sql("SELECT password_hash FROM users")).scalar()
    assert stored.startswith("scrypt$") and "owner-password" not in stored


def test_only_five_accounts(anon):
    for i in range(5):
        assert signup(anon, f"p{i}@example.com").status_code == 200
    assert signup(anon, "p6@example.com").status_code == 403
    assert anon.post("/api/auth/status").json() == {"any": True, "open": False}


def test_each_person_has_their_own_data(api):
    load(api, tsv("AXIS", SPEND))
    day = str(uuid4())
    push(api, "planner_items", "upsert", day, title="owner task")
    owner_cookie = dict(api.cookies)

    api.cookies.clear()
    assert signup(api, "friend@example.com").json()["user"]["owner"] is False
    first = api.post("/api/sync", json=nothing()).json()["changes"]
    assert set(first) == {"categories"} and len(first["categories"]) == 15
    # The same statement, the same fixed ids and the same dates are all separate for the second person.
    assert load(api, tsv("AXIS", SPEND))["added"] == 6
    assert push(api, "net_worth_daily", "upsert", "00000000-0000-4000-8002-000020261228",
                snapshot_date="2026-12-28", mf_inr="1", stocks_inr="2", crypto_inr="3")["results"][0]["status"] == "ok"
    routine = str(uuid4())
    assert push(api, "routines", "upsert", routine, title="walk")["results"][0]["status"] == "ok"
    assert push(api, "routine_logs", "upsert", str(uuid4()), routine_id=routine, log_date="2026-12-28")["results"][0]["status"] == "ok"
    # ...and keeps its foreign keys: a log cannot point at another person's habit.
    assert push(api, "routine_logs", "upsert", str(uuid4()), routine_id=str(uuid4()), log_date="2026-12-27")["results"][0]["status"] == "rejected"
    assert push(api, "planner_items", "update", day, title="taken")["results"][0]["status"] == "rejected"
    assert push(api, "planner_items", "delete", day)["results"][0]["status"] == "ok"

    api.cookies.clear()
    api.cookies.update(owner_cookie)
    mine = api.post("/api/sync", json=nothing()).json()["changes"]
    assert [(i["title"], i["deleted_at"]) for i in mine["planner_items"]] == [("owner task", None)]
    assert len(mine["transactions"]) == 6 and "routines" not in mine and "net_worth_daily" not in mine


def test_a_device_cannot_write_into_another_account(api):
    r = api.post("/api/sync", json={"cursor": 0, "user": str(uuid4()), "mutations": []})
    assert r.status_code == 401


def test_every_table_is_copied_for_new_people(api):
    with engine.connect() as c:
        found = c.execute(sql("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).scalars().all()
    assert set(found) - {"users", "sessions", "broker_keys", "alembic_version"} == set(TABLES)


# --- what is erased ---

def test_finished_tasks_clear_the_next_day_unless_saved(api):
    def add(title, **fields):
        row = str(uuid4())
        assert push(api, "planner_items", "upsert", row, title=title, **fields)["results"][0]["status"] == "ok"
        return row
    yesterday = "2026-12-27T10:00:00+05:30"
    add("done yesterday", is_done=True, done_at=yesterday)
    add("saved", is_done=True, done_at=yesterday, saved=True)
    add("done today", is_done=True, done_at="2026-12-28T00:30:00+05:30")
    add("not finished", scheduled_date="2026-12-01")
    add("finished early", is_done=True, done_at=yesterday, scheduled_date="2026-12-30")
    left = {i["title"] for i in api.post("/api/sync", json=nothing()).json()["changes"]["planner_items"]}
    assert left == {"saved", "done today", "not finished", "finished early"}


def test_saving_brings_back_a_task_the_server_already_erased(api):
    row = str(uuid4())
    push(api, "planner_items", "upsert", row, title="keep me", is_done=True, done_at="2026-12-27T10:00:00+05:30")
    push(api, "planner_items", "upsert", row, title="keep me", is_done=True, done_at="2026-12-27T10:00:00+05:30", saved=True)
    [item] = api.post("/api/sync", json=nothing()).json()["changes"]["planner_items"]
    assert item["saved"] and item["title"] == "keep me"


def test_expenses_over_a_year_old_are_erased_and_not_imported_again(api):
    rows = [("27-12-2025", "UPI/P2M/333333333331/OLD SHOP/x/YES BANK", -100),
            ("28-12-2025", "UPI/P2M/333333333332/EDGE SHOP/x/YES BANK", -50),
            ("01-06-2025", "SALARY OLD", 900)]
    rows = [rows[2], rows[0], rows[1]]
    p = preview(api, tsv("AXIS", rows)).json()
    assert p["tooOld"] == 1 and {r["merchant"] for r in p["new"]} == {"Edge Shop", "SALARY OLD"}
    assert load(api, tsv("AXIS", rows))["added"] == 2
    with engine.begin() as c:  # as if time had passed since the import
        c.execute(sql("UPDATE transactions SET tx_date = '2025-12-01' WHERE direction = 'debit'"))
    txs = state(api)[0]
    assert [t["direction"] for t in txs] == ["credit"]  # earnings are kept
    with engine.connect() as c:
        assert c.execute(sql("SELECT count(*) FROM transactions")).scalar() == 1  # gone, not just hidden


def test_erasing_an_old_payment_keeps_the_other_side_a_transfer(api):
    load(api, tsv("AXIS", [OUT]))
    load(api, tsv("SBI", [IN]))
    with engine.begin() as c:
        c.execute(sql("UPDATE transactions SET tx_date = '2025-01-01' WHERE direction = 'debit'"))
    txs, links = state(api)
    assert [t["direction"] for t in txs] == ["credit"]
    assert [(l["out_tx_id"], l["in_tx_id"] == txs[0]["id"], l["status"]) for l in links] == [(None, True, "auto")]


def test_undo_delete_restores_transfer(api):
    load(api, tsv("AXIS", [OUT]))
    load(api, tsv("SBI", [IN]))
    tx = state(api)[1][0]["out_tx_id"]
    push(api, "transactions", "delete", tx)
    assert state(api)[1] == []
    push(api, "transactions", "restore", tx)
    assert len(state(api)[1]) == 1 and not next(t for t in state(api)[0] if t["id"] == tx)["deleted_at"]


def test_groups_by_words_and_direction():
    g = [("expense", "Food", "swiggy"), ("expense", "Groceries", "zepto"), ("expense", "Transit", "ola"),
         ("income", "Refunds", "rev.of"), ("income", "Salary", "salary")]
    assert category("ECOM PUR/ZEPTONOW/MUMBAI", "debit", g) == "Groceries"
    assert category("UPI/P2M/1/COLA SHOP", "debit", g) == "Other" and category("UPI/OLA/x", "debit", g) == "Transit"
    assert category("Rev.of  No Sal Credit Chrgs", "credit", g) == "Refunds"
    assert category("SWIGGY SALARY", "credit", g) == "Salary" and category("NEFT/x", "credit", g) == "Other income"


PETROL = ("01-12-2026", "UPI/P2M/444444444441/SRI SAI FILLING STAT/Sent u/YES BANK", -500)


def test_edit_names_and_reasons_during_upload(api):
    rows = [SPEND[0], PETROL, ("02-12-2026", "NEFT/ABCD12345678/ACME SALARY", 90000)]
    p = preview(api, tsv("AXIS", rows)).json()["new"]
    assert [r["category"] for r in p] == ["Food", "Other", "Salary"] and p[1]["narration"] == PETROL[1]
    load(api, tsv("AXIS", rows), edits={1: {"merchant": " HP pump ", "category": "Petrol", "note": "Bike"}})
    tx = {t["stmt_seq"]: t for t in state(api)[0]}
    assert (tx[1]["merchant"], tx[1]["category"], tx[1]["user_note"], tx[1]["is_reviewed"]) == ("HP pump", "Petrol", "Bike", True)
    assert tx[1]["raw_narration"] == PETROL[1] and tx[1]["amount"] == "500.00"
    assert not tx[0]["is_reviewed"] and tx[0]["user_note"] is None
    # editing never affects duplicate checks
    assert load(api, xlsx("AXIS", rows))["added"] == 0


def test_edited_payee_is_remembered_but_not_its_reason(api):
    load(api, tsv("AXIS", [PETROL]), edits={0: {"merchant": "HP pump", "category": "Petrol", "note": "Bike"}})
    again = ("09-12-2026", PETROL[1].replace("444444444441", "444444444442"), -300)
    [r] = preview(api, tsv("AXIS", [again])).json()["new"]
    assert (r["merchant"], r["category"]) == ("HP pump", "Petrol")
    load(api, tsv("AXIS", [again]))
    assert next(t for t in state(api)[0] if t["amount"] == "300.00")["user_note"] is None


def test_custom_group_sorts_new_uploads(api):
    push(api, "categories", "upsert", str(uuid4()), kind="expense", name="Fuel", keywords="filling stat", sort=0)
    assert preview(api, tsv("AXIS", [PETROL])).json()["new"][0]["category"] == "Fuel"
    r = push(api, "categories", "upsert", str(uuid4()), kind="other", name="Bad")
    assert r["results"][0]["status"] == "rejected"


def test_bad_edits_are_refused(api):
    i = preview(api, tsv("AXIS", [PETROL])).json()["importId"]
    for e in ({"merchant": "", "category": "x"}, {"merchant": "x" * 121, "category": "x"}):
        assert api.post(f"/api/statements/{i}/commit", json={"edits": {"0": e}}).status_code == 422
    assert state(api)[0] == []


def test_goal_history_keeps_one_value_per_day(api):
    g, log = str(uuid4()), str(uuid4())
    push(api, "goals", "upsert", g, title="Save", horizon="year", target="100", current="10")
    for v in ("10", "25"):
        push(api, "goal_logs", "upsert", log, goal_id=g, log_date="2026-12-28", value=v)
    [r] = api.post("/api/sync", json={"cursor": 0, "mutations": []}).json()["changes"]["goal_logs"]
    assert r["value"] == "25.00"


def test_done_time_is_stored(api):
    i = str(uuid4())
    push(api, "planner_items", "upsert", i, title="x")
    push(api, "planner_items", "update", i, is_done=True, done_at="2026-12-28T20:15:00.000Z")
    [r] = api.post("/api/sync", json={"cursor": 0, "mutations": []}).json()["changes"]["planner_items"]
    assert r["is_done"] and r["done_at"].startswith("2026-12-28T")


def test_row_deleted_during_upload_is_remembered_and_can_be_added_back(api):
    r = load(api, tsv("AXIS", SPEND), exclude=[0, 3])
    assert (r["added"], r["deleted"]) == (4, 2)
    for data in (tsv("AXIS", SPEND), xlsx("AXIS", SPEND)):  # same file, then the same month in another format
        p = preview(api, data).json()
        assert p["new"] == [] and [d["seq"] for d in p["deleted"]] == [0, 3]
        assert load(api, data)["added"] == 0
        assert sum(bool(t["deleted_at"]) for t in state(api)[0]) == 2
    swiggy = p["deleted"][0]["id"]
    assert load(api, tsv("AXIS", SPEND), restore=[swiggy])["restored"] == 1
    rows = state(api)[0]
    assert len(rows) == 6 and [t["stmt_seq"] for t in rows if t["deleted_at"]] == [3]


def test_restore_only_touches_rows_in_this_statement(api):
    load(api, tsv("AXIS", [SPEND[0]]), exclude=[0])
    other = state(api)[0][0]["id"]
    assert load(api, tsv("SBI", [IN]), restore=[other, str(uuid4())])["restored"] == 0
    assert next(t for t in state(api)[0] if t["id"] == other)["deleted_at"]


def test_deleted_payment_is_not_offered_as_a_transfer(api):
    assert load(api, tsv("AXIS", [OUT]), exclude=[0])["transfersToConfirm"] == 0
    assert load(api, tsv("SBI", [IN]))["transfersLinked"] == 0


def typed(api, amount, day, name="Coffee", awaiting=True):
    account, row = "00000000-0000-4000-8000-00000000ca54", str(uuid4())
    push(api, "accounts", "upsert", account, name="Cash", bank="CASH")
    out = push(api, "transactions", "upsert", row, account_id=account, tx_date=day, direction="debit", amount=amount,
               raw_narration=name, merchant=name, category="Food", user_note="with team", flow="expense",
               is_reviewed=True, awaiting_statement=awaiting)
    assert out["results"][0]["status"] == "ok", out
    return row


def test_typed_upi_payment_is_not_counted_again_by_its_statement(api):
    mine = typed(api, "480.00", "2026-12-02")  # statement says 1 Dec
    p = preview(api, tsv("AXIS", SPEND)).json()
    assert p["new"][0]["typed"] == {"name": "Coffee", "category": "Food", "note": "with team"}
    assert load(api, tsv("AXIS", SPEND))["matched"] == 1
    rows = state(api)[0]
    old = next(t for t in rows if t["id"] == mine)
    new = next(t for t in rows if t["id"] == old["merged_into"])
    assert old["deleted_at"] and (new["merchant"], new["user_note"], new["source"]) == ("Coffee", "with team", "statement")
    assert sum(not t["deleted_at"] for t in rows) == 6
    assert load(api, tsv("AXIS", SPEND)) ["added"] == 0


def test_typed_payment_kept_when_row_is_separate_deleted_or_not_waiting(api):
    a = typed(api, "480.00", "2026-12-01")
    b = typed(api, "20.00", "2026-12-02", awaiting=False)  # ATM or other cash never merges
    assert load(api, tsv("AXIS", SPEND), separate=[0])["matched"] == 0
    assert all(not t["deleted_at"] for t in state(api)[0] if t["id"] in (a, b))
    assert load(api, tsv("SBI", [("01-12-2026", "UPI/P2M/999999999999/X/Se/SBI", -480)]), exclude=[0])["matched"] == 0


def test_bills_and_marks_sync(api):
    bill, mark = str(uuid4()), str(uuid4())
    push(api, "bills", "upsert", bill, name="Rent", amount="15000.00", category="Bills", cadence="monthly", due_date="2026-12-05")
    out = push(api, "bill_marks", "upsert", mark, bill_id=bill, due_date="2026-12-05", paid=True)
    assert out["results"][0]["status"] == "ok"
    ch = out["changes"]
    assert ch["bills"][0]["amount"] == "15000.00" and ch["bill_marks"][0]["paid"] is True
    bad = push(api, "bills", "upsert", str(uuid4()), name="x", amount="-1", category="Bills", due_date="2026-12-05")
    assert bad["results"][0]["status"] == "rejected"
