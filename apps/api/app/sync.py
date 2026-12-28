"""One round trip: apply queued device changes, return everything newer than the cursor."""
import logging
from datetime import date, datetime, time
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from .auth import User, require_session
from .db import lock_writes
from .retention import purge
from .tenancy import begin

log = logging.getLogger("monolith.sync")
router = APIRouter(prefix="/api")
PAGE = 1000

# Column allowlists. Names are interpolated into SQL, so only these constants may reach it.
CREATE: dict[str, set[str]] = {
    "accounts": {"name", "bank", "last4"},
    "categories": {"kind", "name", "keywords", "sort"},
    "bills": {"kind", "name", "amount", "category", "cadence", "due_date"},
    "routines": {"title", "time_of_day", "cadence"},
    "routine_logs": {"routine_id", "log_date", "done"},
    "goals": {"title", "horizon", "unit", "target", "current"},
    "goal_logs": {"goal_id", "log_date", "value"},
    "planner_items": {"title", "description", "scheduled_date", "scheduled_time", "duration_min", "is_done",
                      "done_at", "saved"},
    "notes": {"title", "body_md"},
    "budgets": {"month", "amount"},
    "transactions": {"account_id", "tx_date", "direction", "amount", "raw_narration", "merchant",
                     "flow", "category", "user_note", "is_reviewed", "location_label", "awaiting_statement"},
    "bill_marks": {"bill_id", "due_date", "paid", "atm_cash", "tx_id"},
    "transaction_links": {"out_tx_id", "in_tx_id", "status", "matched_by"},
    "holdings": {"asset_class", "name", "units", "avg_price", "current_price", "prev_price", "price_as_of"},
    "net_worth_daily": {"snapshot_date", "mf_inr", "stocks_inr", "crypto_inr"},
}
# Bank-supplied fields on a transaction are read-only.
UPDATE = {**CREATE,
          "transactions": {"category", "user_note", "is_reviewed", "location_label", "merchant"},
          "transaction_links": {"status"}}


class Mutation(BaseModel):
    id: UUID
    table: str
    rowId: UUID
    op: Literal["upsert", "update", "delete", "restore"]
    fields: dict[str, Any] = Field(default_factory=dict)


class SyncRequest(BaseModel):
    cursor: int = Field(ge=0)
    user: UUID | None = None  # whose data the device holds
    mutations: list[Mutation] = Field(max_length=500)


class Rejected(Exception):
    pass


def restore_transaction(c: Connection, tx_id: UUID) -> None:
    """Add back a deleted transaction, with any transfer link that the same delete removed."""
    c.execute(text("""UPDATE transaction_links l SET deleted_at = NULL FROM transactions t
                      WHERE t.id = :id AND l.deleted_at = t.deleted_at
                        AND (l.out_tx_id = t.id OR l.in_tx_id = t.id)"""), {"id": tx_id})
    c.execute(text("UPDATE transactions SET deleted_at = NULL WHERE id = :id"), {"id": tx_id})


def _apply(c: Connection, m: Mutation) -> None:
    if m.table not in CREATE:
        raise Rejected("Unknown table.")
    if any(isinstance(v, (dict, list)) or (isinstance(v, str) and len(v) > 200_000) for v in m.fields.values()):
        raise Rejected("Invalid value.")
    if m.op == "delete":
        c.execute(text(f"UPDATE {m.table} SET deleted_at = now() WHERE id = :id AND deleted_at IS NULL"), {"id": m.rowId})
        if m.table == "transactions":
            c.execute(text("""UPDATE transaction_links SET deleted_at = now()
                              WHERE deleted_at IS NULL AND (out_tx_id = :id OR in_tx_id = :id)"""), {"id": m.rowId})
        return
    if m.op == "restore":
        if m.table == "transactions":
            restore_transaction(c, m.rowId)
        else:
            c.execute(text(f"UPDATE {m.table} SET deleted_at = NULL WHERE id = :id"), {"id": m.rowId})
        return
    allowed = CREATE if m.op == "upsert" else UPDATE
    extra = set(m.fields) - allowed[m.table]
    if extra or not m.fields:
        raise Rejected("Field cannot be changed: " + ", ".join(sorted(extra)))
    cols = sorted(m.fields)
    params = {**m.fields, "id": m.rowId}
    if m.op == "update":
        sets = ", ".join(f"{k} = :{k}" for k in cols)
        if not c.execute(text(f"UPDATE {m.table} SET {sets} WHERE id = :id"), params).rowcount:
            raise Rejected("Item no longer exists.")
        return
    # Creating again with the same id updates it, but never a bank-supplied field.
    safe = [k for k in cols if k in UPDATE[m.table]]
    if m.table == "transactions":
        cols, params = [*cols, "source"], {**params, "source": "manual"}
    conflict = "DO UPDATE SET " + ", ".join(f"{k} = EXCLUDED.{k}" for k in safe) if safe else "DO NOTHING"
    c.execute(text(f"""INSERT INTO {m.table} (id, {", ".join(cols)})
                       VALUES (:id, {", ".join(":" + k for k in cols)})
                       ON CONFLICT (id) {conflict}"""), params)


def _json(v: Any) -> Any:
    if isinstance(v, Decimal):
        return str(v)
    if isinstance(v, time):
        return v.strftime("%H:%M")
    if isinstance(v, (date, datetime, UUID)):
        return v.isoformat() if not isinstance(v, UUID) else str(v)
    return v


HIDDEN = {"tx_hash"}


def _row(r: Any) -> dict:
    return {k: _json(v) for k, v in r._mapping.items() if k not in HIDDEN}


def pull(c: Connection, cursor: int) -> dict:
    changes, limits = {}, []
    for t in CREATE:
        rows = c.execute(text(f"SELECT * FROM {t} WHERE rev > :c ORDER BY rev LIMIT :n"),
                         {"c": cursor, "n": PAGE}).all()
        if rows:
            changes[t] = [_row(r) for r in rows]
            if len(rows) == PAGE:
                limits.append(rows[-1].rev)
    # If a table was cut off, stop every table at that point so nothing is skipped.
    if limits:
        top = min(limits)
        changes = {t: kept for t, rs in changes.items() if (kept := [r for r in rs if r["rev"] <= top])}
    else:
        top = max((rs[-1]["rev"] for rs in changes.values()), default=cursor)
    return {"changes": changes, "cursor": top, "hasMore": bool(limits)}


@router.post("/sync")
def sync(body: SyncRequest, user: User = Depends(require_session)):
    if body.user and str(body.user) != user.id:
        raise HTTPException(401, "Sign in again.")  # never write one person's changes into another's account
    results = []
    with begin(user.schema) as c:
        lock_writes(c)  # also for pure reads: a commit between two table reads could be skipped
        for m in body.mutations:
            try:
                with c.begin_nested():
                    new = c.execute(text("""INSERT INTO applied_mutations (mutation_id) VALUES (:i)
                                            ON CONFLICT DO NOTHING RETURNING 1"""), {"i": m.id}).first()
                    if new:
                        _apply(c, m)
                results.append({"id": str(m.id), "status": "ok"})
            except (Rejected, DBAPIError) as e:
                if isinstance(e, DBAPIError) and e.connection_invalidated:
                    raise
                # Log the kind of failure only; values may contain personal finance data.
                log.warning("mutation rejected table=%s op=%s kind=%s", m.table if m.table in CREATE else "?", m.op, type(e).__name__)
                row = None
                if m.table in CREATE:
                    r = c.execute(text(f"SELECT * FROM {m.table} WHERE id = :i"), {"i": m.rowId}).first()
                    row = _row(r) if r else None
                results.append({"id": str(m.id), "status": "rejected", "row": row,
                                "error": str(e) if isinstance(e, Rejected) else "The server could not accept this change."})
        purge(c)  # after the changes above, so something just saved is kept
        return {"results": results, **pull(c, body.cursor)}
