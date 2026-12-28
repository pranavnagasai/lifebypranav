"""Statement upload: preview first, then commit. Each bank transaction is stored once."""
import hashlib
import json
from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text

from . import classify
from .auth import User, require_session
from .db import lock_writes
from .parser import MAX_BYTES, StatementError, parse
from .retention import recent
from .sync import restore_transaction
from .tenancy import begin

router = APIRouter(prefix="/api/statements")


def _key(tx_date, direction, amount) -> tuple:
    return (str(tx_date), direction, f"{Decimal(amount):.2f}")


def compare(rows: list[dict], stored: list) -> tuple[list[dict], list[tuple], list[dict]]:
    """Split statement rows into (new, [(row, stored row)] duplicates, uncertain).

    Rows are grouped by date + direction + amount and paired one to one with stored rows
    by bank reference, then running balance, then narration.
    """
    groups: dict[tuple, list] = defaultdict(list)
    for s in stored:
        groups[_key(s.tx_date, s.direction, s.amount)].append(s)
    incoming: dict[tuple, list[dict]] = defaultdict(list)
    for r in rows:
        incoming[_key(r["tx_date"], r["direction"], r["amount"])].append(r)

    new, uncertain, dupes = [], [], []
    tests = (
        lambda r, s: r["bank_ref"] and r["bank_ref"] == s.bank_ref,
        lambda r, s: s.balance_after is not None and Decimal(r["balance"]) == s.balance_after,
        lambda r, s: r["narration"] == s.raw_narration,
    )
    for k, left in incoming.items():
        have = list(groups.get(k, []))
        for same in tests:
            rest = []
            for r in left:
                hit = next((s for s in have if same(r, s)), None)
                if hit is not None:
                    have.remove(hit)
                    dupes.append((r, hit))
                else:
                    rest.append(r)
            left = rest
        (uncertain if have else new).extend(left)
    order = lambda r: r["seq"]
    return sorted(new, key=order), dupes, sorted(uncertain, key=order)


def _stored(c: Connection, account_id, rows: list[dict]) -> list:
    if not account_id or not rows:
        return []
    days = [r["tx_date"] for r in rows]
    # Includes deleted rows on purpose, so a re-import does not bring them back.
    return c.execute(text("""SELECT * FROM transactions WHERE account_id = :a AND source = 'statement'
                             AND tx_date BETWEEN :f AND :t"""), {"a": account_id, "f": min(days), "t": max(days)}).all()


def _account(c: Connection, bank: str, last4: str):
    return c.execute(text("""SELECT id FROM accounts WHERE bank = :b AND last4 = :l
                             ORDER BY created_at LIMIT 1"""), {"b": bank, "l": last4}).scalar()


def _labels(c: Connection, rows: list[dict]) -> dict[int, tuple[str, str]]:
    """Name and group for each row. A payee the owner has edited before keeps that name and group."""
    groups = [tuple(g) for g in c.execute(text(
        "SELECT kind, name, keywords FROM categories WHERE deleted_at IS NULL ORDER BY sort, created_at, id"))]
    known: dict[tuple, tuple[str, str]] = {}
    for t in c.execute(text("""SELECT direction, raw_narration, merchant, category FROM transactions
                               WHERE is_reviewed AND source = 'statement' AND deleted_at IS NULL
                               ORDER BY updated_at DESC LIMIT 5000""")):
        payee = classify.merchant(t.raw_narration)
        known.setdefault((t.direction, payee), (t.merchant or payee, t.category))
    out = {}
    for r in rows:
        payee = classify.merchant(r["narration"])
        out[r["seq"]] = known.get((r["direction"], payee)) or (
            payee, classify.category(r["narration"], r["direction"], groups))
    return out


def _typed(c: Connection, rows: list[dict]) -> dict[int, object]:
    """Statement payments the owner already typed in by hand (UPI or card), by seq.

    Same amount, within three days. Each typed entry is matched once, so it is counted once.
    """
    waiting = c.execute(text("""SELECT id, tx_date, amount, merchant, category, user_note FROM transactions
                                WHERE awaiting_statement AND deleted_at IS NULL AND direction = 'debit'
                                ORDER BY tx_date, created_at""")).all()
    out: dict[int, object] = {}
    for r in rows:
        if r["direction"] != "debit":
            continue
        day = date.fromisoformat(r["tx_date"])
        near = [w for w in waiting if w.amount == Decimal(r["amount"]) and abs((w.tx_date - day).days) <= 3]
        if near:
            out[r["seq"]] = best = min(near, key=lambda w: abs((w.tx_date - day).days))
            waiting.remove(best)
    return out


def _public(r: dict, labels: dict[int, tuple[str, str]]) -> dict:
    name, group = labels[r["seq"]]
    return {"seq": r["seq"], "date": r["tx_date"], "merchant": name, "category": group,
            "direction": r["direction"], "amount": r["amount"], "narration": r["narration"]}


@router.post("/preview")
def preview(file: UploadFile = File(), password: str | None = Form(None, max_length=128),
            user: User = Depends(require_session)):
    data = file.file.read(MAX_BYTES + 1)
    try:
        st = parse(data, password)
    except StatementError as e:
        raise HTTPException(422, {"code": e.code, "message": str(e)})
    doc = st.to_json()
    rows = recent(doc["rows"])
    with begin(user.schema) as c:
        done = c.execute(text("""SELECT created_at::date FROM statement_imports
                                 WHERE file_sha256 = :h AND status = 'committed'"""), {"h": st.file_sha256}).scalar()
        new, dupes, unsure = compare(rows, _stored(c, _account(c, st.bank, st.last4), rows))
        labels = _labels(c, new + unsure)
        typed = _typed(c, new)
        import_id = uuid4()
        c.execute(text("DELETE FROM statement_imports WHERE status = 'preview' AND created_at < now() - interval '1 day'"))
        c.execute(text("""INSERT INTO statement_imports (id, bank, file_sha256, status, parsed)
                          VALUES (:i, :b, :h, 'preview', CAST(:p AS jsonb))"""),
                  {"i": import_id, "b": st.bank, "h": st.file_sha256, "p": json.dumps(doc)})
    days = [r["tx_date"] for r in doc["rows"]]
    return {"importId": str(import_id), "bank": st.bank, "last4": st.last4, "from": min(days), "to": max(days),
            "alreadyImportedOn": done.isoformat() if done else None,
            "total": len(rows), "duplicates": len(dupes), "tooOld": len(doc["rows"]) - len(rows),
            # Still deleted unless the owner adds them back.
            "deleted": [{**_public(r, {r["seq"]: (s.merchant or r["narration"], s.category)}), "id": str(s.id)}
                        for r, s in dupes if s.deleted_at],
            "new": [_public(r, labels) | ({"typed": {"name": t.merchant, "category": t.category, "note": t.user_note}}
                                          if (t := typed.get(r["seq"])) else {}) for r in new], "uncertain": [_public(r, labels) for r in unsure]}


class RowEdit(BaseModel):
    merchant: str = Field(min_length=1, max_length=120)
    category: str = Field(min_length=1, max_length=40)
    note: str | None = Field(None, max_length=500)


class Commit(BaseModel):
    include: list[int] = Field(default=[], max_length=20_000)  # "possible duplicate" rows the user chose to add
    exclude: list[int] = Field(default=[], max_length=20_000)  # new rows to store as deleted, so later uploads know
    restore: list[UUID] = Field(default=[], max_length=20_000)  # deleted earlier, now added back
    separate: list[int] = Field(default=[], max_length=20_000)  # not the same as the typed entry it matched
    edits: dict[int, RowEdit] = Field(default={}, max_length=20_000)  # by seq; only rows the user changed


@router.post("/{import_id}/commit")
def commit(import_id: UUID, body: Commit, user: User = Depends(require_session)):
    with begin(user.schema) as c:
        lock_writes(c)
        imp = c.execute(text("SELECT * FROM statement_imports WHERE id = :i FOR UPDATE"), {"i": import_id}).first()
        if not imp:
            raise HTTPException(404, {"code": "expired", "message": "This preview expired. Upload the file again."})
        if imp.status == "committed":
            return imp.result  # retry after a lost response
        doc = imp.parsed
        account = _account(c, doc["bank"], doc["last4"])
        if not account:
            account = uuid4()
            c.execute(text("INSERT INTO accounts (id, name, bank, last4) VALUES (:i, :n, :b, :l)"),
                      {"i": account, "n": {"AXIS": "Axis"}.get(doc["bank"], doc["bank"]), "b": doc["bank"], "l": doc["last4"]})
        # Compare again under the lock: another device may have imported since the preview.
        rows = recent(doc["rows"])
        stored = _stored(c, account, rows)
        new, dupes, unsure = compare(rows, stored)
        chosen, excluded = set(body.include), set(body.exclude)
        # Only rows that are both in this statement and deleted can be added back here.
        restore = {s.id for _, s in dupes if s.deleted_at} & set(body.restore)
        for tx_id in restore:
            restore_transaction(c, tx_id)
        add = sorted(new + [r for r in unsure if r["seq"] in chosen], key=lambda r: r["seq"])
        labels = _labels(c, add)
        typed = _typed(c, [r for r in new if r["seq"] not in excluded | set(body.separate)])
        count: Counter = Counter()
        for s in stored:
            k = _key(s.tx_date, s.direction, s.amount)
            count[k] = max(count[k], s.occurrence_no)
        for r in add:
            k = _key(r["tx_date"], r["direction"], r["amount"])
            count[k] += 1
            digest = hashlib.sha256("|".join([str(account), *k, str(count[k])]).encode()).hexdigest()
            edit, mine = body.edits.get(r["seq"]), typed.get(r["seq"])
            if edit:
                name, group, note = edit.merchant.strip() or labels[r["seq"]][0], edit.category, (edit.note or "").strip() or None
            elif mine:  # keep what the owner typed
                name, group, note = mine.merchant, mine.category, mine.user_note
            else:
                (name, group), note = labels[r["seq"]], None
            row_id = uuid4()
            c.execute(text("""
                INSERT INTO transactions (id, account_id, tx_date, direction, amount, raw_narration, merchant, bank_ref,
                    balance_after, occurrence_no, tx_hash, stmt_seq, source, flow, category,
                    user_note, is_reviewed, deleted_at)
                VALUES (:id, :a, :d, :dir, :amt, :n, :m, :ref, :bal, :occ, :h, :seq, 'statement', :f, :cat,
                    :note, :rev, CASE WHEN :gone THEN now() END)"""),
                {"id": row_id, "a": account, "d": r["tx_date"], "dir": r["direction"], "amt": r["amount"],
                 "n": r["narration"], "m": name, "ref": r["bank_ref"], "bal": r["balance"],
                 "occ": count[k], "h": digest, "seq": r["seq"], "f": classify.flow(r["direction"], r["narration"]),
                 "cat": group, "note": note, "rev": bool(edit or mine), "gone": r["seq"] in excluded})
            if mine:  # the bank row replaces the typed one
                c.execute(text("""UPDATE transactions SET deleted_at = now(), merged_into = :new,
                                      awaiting_statement = FALSE WHERE id = :old"""), {"new": row_id, "old": mine.id})
                c.execute(text("UPDATE bill_marks SET tx_id = :new WHERE tx_id = :old"), {"new": row_id, "old": mine.id})
        last = doc["rows"][-1]
        c.execute(text("""UPDATE accounts SET last_balance = :b, balance_as_of = :d
                          WHERE id = :i AND (balance_as_of IS NULL OR balance_as_of <= :d)"""),
                  {"b": last["balance"], "d": last["tx_date"], "i": account})
        linked, suggested = match_transfers(c, account, doc["holder"])
        gone = sum(r["seq"] in excluded for r in add)
        result = {"added": len(add) - gone, "deleted": gone, "restored": len(restore), "duplicates": len(dupes),
                  "skipped": len(unsure) - (len(add) - len(new)),
                  "transfersLinked": linked, "transfersToConfirm": suggested, "matched": len(typed)}
        # The parsed rows are now in the ledger; keep only the file fingerprint and counts.
        c.execute(text("DELETE FROM statement_imports WHERE file_sha256 = :h AND id <> :i"), {"h": imp.file_sha256, "i": import_id})
        c.execute(text("""UPDATE statement_imports SET status = 'committed', account_id = :a, parsed = NULL,
                          result = CAST(:r AS jsonb) WHERE id = :i"""),
                  {"a": account, "r": json.dumps(result), "i": import_id})
        return result


def match_transfers(c: Connection, account: UUID, holder: str) -> tuple[int, int]:
    """Pair money leaving one of the owner's accounts with money arriving in another.

    Same bank reference: linked. Anything weaker is only suggested, and a suggestion
    still counts as spending until the owner confirms it.
    """
    pairs = c.execute(text("""
        SELECT o.id AS out_id, i.id AS in_id, abs(o.tx_date - i.tx_date) AS gap,
               (o.bank_ref IS NOT NULL AND o.bank_ref = i.bank_ref) AS same_ref
        FROM transactions o JOIN transactions i
          ON o.amount = i.amount AND o.account_id <> i.account_id AND abs(o.tx_date - i.tx_date) <= 3
        WHERE o.direction = 'debit' AND i.direction = 'credit' AND i.flow <> 'refund'
          AND o.source = 'statement' AND i.source = 'statement'
          AND o.deleted_at IS NULL AND i.deleted_at IS NULL AND :a IN (o.account_id, i.account_id)
          AND NOT EXISTS (SELECT 1 FROM transaction_links l WHERE l.deleted_at IS NULL AND (
                (l.out_tx_id = o.id AND l.in_tx_id = i.id)
             OR (l.status IN ('auto','confirmed') AND l.in_tx_id = i.id)
             OR (l.status IN ('auto','confirmed') AND l.out_tx_id = o.id AND l.in_tx_id IS NOT NULL)
             -- an open question is only replaced by a definite reference match
             OR (l.status = 'suggested' AND l.in_tx_id IS NOT NULL AND (l.out_tx_id = o.id OR l.in_tx_id = i.id)
                 AND o.bank_ref IS DISTINCT FROM i.bank_ref)))
        ORDER BY same_ref DESC, gap, o.id, i.id"""), {"a": account}).all()
    used: set = set()
    linked = suggested = 0
    for p in pairs:
        if p.out_id in used or p.in_id in used:
            continue
        if p.same_ref:
            c.execute(text("""UPDATE transaction_links SET deleted_at = now() WHERE deleted_at IS NULL
                              AND status = 'suggested' AND in_tx_id IS NOT NULL
                              AND (out_tx_id = :o OR in_tx_id = :i)"""), {"o": p.out_id, "i": p.in_id})
        # Complete a one-sided link made before the other statement was uploaded.
        half = c.execute(text("""SELECT id, status FROM transaction_links WHERE deleted_at IS NULL
                                 AND out_tx_id = :o AND in_tx_id IS NULL"""), {"o": p.out_id}).first()
        if half and half.status == "rejected" and not p.same_ref:
            continue
        status = "auto" if p.same_ref else (half.status if half and half.status == "confirmed" else "suggested")
        if half:
            c.execute(text("UPDATE transaction_links SET in_tx_id = :i, status = :s, matched_by = :m WHERE id = :id"),
                      {"i": p.in_id, "s": status, "m": "reference" if p.same_ref else "amount_date", "id": half.id})
        else:
            _link(c, p.out_id, p.in_id, status, "reference" if p.same_ref else "amount_date")
        used |= {p.out_id, p.in_id}
        linked += status == "auto"
        suggested += status == "suggested"
    # Sent to your own name, but the other bank's statement is not here yet.
    alone = c.execute(text("""
        SELECT id, raw_narration FROM transactions t WHERE account_id = :a AND direction = 'debit'
          AND source = 'statement' AND deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM transaction_links l WHERE l.out_tx_id = t.id)"""), {"a": account}).all()
    for t in alone:
        if classify.looks_like_own_transfer(t.raw_narration, holder):
            _link(c, t.id, None, "suggested", "own_name")
            suggested += 1
    return linked, suggested


def _link(c: Connection, out_id, in_id, status: str, by: str) -> None:
    c.execute(text("""INSERT INTO transaction_links (id, out_tx_id, in_tx_id, status, matched_by)
                      VALUES (:id, :o, :i, :s, :m)"""), {"id": uuid4(), "o": out_id, "i": in_id, "s": status, "m": by})
