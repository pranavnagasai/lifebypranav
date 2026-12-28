"""Turn a bank statement file into rows. Pure: no database, nothing written to disk.

Works on any SBI/Axis table that has date, narration, debit, credit and balance
columns, and refuses files whose running balance does not add up.
"""
import csv
import hashlib
import io
import re
import zipfile
from dataclasses import asdict, dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

import msoffcrypto
import openpyxl
import xlrd

MAX_BYTES, MAX_UNZIPPED, MAX_ROWS = 10 * 1024 * 1024, 60 * 1024 * 1024, 20_000
CFB, ZIP = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", b"PK\x03\x04"


class StatementError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass
class Row:
    tx_date: str
    narration: str
    direction: str
    amount: str
    balance: str
    bank_ref: str | None
    seq: int


@dataclass
class Statement:
    bank: str
    last4: str
    holder: str
    file_sha256: str
    rows: list[Row]

    def to_json(self) -> dict:
        return asdict(self)


def parse(data: bytes, password: str | None = None) -> Statement:
    if len(data) > MAX_BYTES:
        raise StatementError("too_large", "This file is over 10 MB.")
    try:
        grid = _grid(data, password)
    except StatementError:
        raise
    except Exception as e:  # malformed file: parser libraries raise many unrelated types
        raise StatementError("unreadable", "This file could not be read as a bank statement.") from e
    return _statement(grid, hashlib.sha256(data).hexdigest())


def _grid(data: bytes, password: str | None) -> list[list]:
    if data.startswith(CFB):
        office = msoffcrypto.OfficeFile(io.BytesIO(data))
        if office.is_encrypted():
            if not password:
                raise StatementError("needs_password", "This statement is password-protected.")
            out = io.BytesIO()
            try:
                office.load_key(password=password)
                office.decrypt(out)
            except Exception as e:
                raise StatementError("wrong_password", "That password did not open the statement.") from e
            data = out.getvalue()
    if data.startswith(CFB):
        sheet = xlrd.open_workbook(file_contents=data).sheet_by_index(0)
        return [[_xls_cell(c, sheet.book.datemode) for c in sheet.row(i)] for i in range(min(sheet.nrows, MAX_ROWS))]
    if data.startswith(ZIP):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED:
                raise StatementError("too_large", "This file is too large once unpacked.")
        sheet = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True).worksheets[0]
        return [list(r) for r in sheet.iter_rows(max_row=MAX_ROWS, max_col=40, values_only=True)]
    if data.startswith(b"%PDF"):
        raise StatementError("unsupported", "PDF import is not ready yet. Download the Excel statement instead.")
    # SBI's "Excel" download has historically been tab-separated text named .xls
    for enc in ("utf-8-sig", "utf-16", "cp1252"):
        try:
            body = data.decode(enc)
            break
        except UnicodeError:
            continue
    if "\x00" in body:
        raise StatementError("unsupported", "This file type is not supported.")
    return list(csv.reader(io.StringIO(body), delimiter="\t" if "\t" in body else ","))[:MAX_ROWS]


def _xls_cell(c, datemode):
    return xlrd.xldate_as_datetime(c.value, datemode) if c.ctype == xlrd.XL_CELL_DATE else c.value


COLUMNS = {
    "date": ("tran date", "txn date", "transaction date", "date"),
    "narration": ("particulars", "description", "narration", "transaction details", "details"),
    "debit": ("dr", "debit", "withdrawal", "withdrawals", "debit amount", "withdrawal amt"),
    "credit": ("cr", "credit", "deposit", "deposits", "credit amount", "deposit amt"),
    "balance": ("bal", "balance", "closing balance", "running balance"),
    "ref": ("chqno", "chq no", "ref no cheque no", "cheque no", "ref no", "reference", "cheque no reference no"),
}


def _s(v) -> str:
    return re.sub(r"\s+", " ", "" if v is None else str(v)).strip()


def _header(row: list) -> dict[str, int] | None:
    names = [re.sub(r"\s+", " ", re.sub(r"\(.*?\)|[^a-z ]", " ", _s(v).lower())).strip() for v in row]
    found = {k: next((names.index(a) for a in aliases if a in names), None) for k, aliases in COLUMNS.items()}
    return found if all(found[k] is not None for k in ("date", "narration", "debit", "credit", "balance")) else None


def _date(v) -> str | None:
    if isinstance(v, (datetime, date)):
        return v.strftime("%Y-%m-%d")
    for f in ("%d-%m-%Y", "%d/%m/%Y", "%d %b %Y", "%d-%b-%Y", "%d/%m/%y", "%d-%m-%y", "%d-%b-%y", "%d %b %y"):
        try:
            return datetime.strptime(_s(v), f).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return None


def _money(v) -> Decimal | None:
    s = re.sub(r"[,\s₹]|INR|Rs\.?|CR$", "", _s(v), flags=re.I)
    if s in ("", "-"):
        return None
    try:
        d = Decimal(s)
    except InvalidOperation:
        return None
    return d.quantize(Decimal("0.01")) if d.is_finite() else None


def bank_ref(narration: str, ref_cell: str = "") -> str | None:
    """12-digit UPI/IMPS reference, or a NEFT/RTGS UTR."""
    for s in (narration, ref_cell):
        if m := re.search(r"(?<!\d)(\d{12})(?!\d)", s):
            return m.group(1)
        if m := re.search(r"(?:NEFT|RTGS)\W+(?:\w+\W+)??([A-Z]{4}[A-Z0-9]{8,18})\b", s):
            return m.group(1)
    return None


def _statement(grid: list[list], sha: str) -> Statement:
    at = next((i for i, r in enumerate(grid) if _header(r)), None)
    if at is None:
        raise StatementError("no_table", "No transaction table was found in this file.")
    col = _header(grid[at])
    preamble = [" ".join(filter(None, map(_s, r))) for r in grid[:at]]
    bank, last4, holder = _identify("\n".join(preamble))

    rows: list[Row] = []
    for r in grid[at + 1:]:
        cell = lambda k: r[col[k]] if col[k] is not None and col[k] < len(r) else None
        d = _date(cell("date"))
        if not d:
            continue
        debit, credit, bal = _money(cell("debit")) or 0, _money(cell("credit")) or 0, _money(cell("balance"))
        if not debit and not credit:
            continue
        if bal is None or debit < 0 or credit < 0 or (debit and credit):
            raise StatementError("bad_row", f"Row dated {d} could not be understood. Nothing was imported.")
        text = _s(cell("narration"))
        rows.append(Row(d, text, "debit" if debit else "credit", str(debit or credit), str(bal),
                        bank_ref(text, _s(cell("ref"))), 0))
    if not rows:
        raise StatementError("empty", "This statement has no transactions.")
    if not _adds_up(rows):
        rows.reverse()  # some exports list newest first
        if not _adds_up(rows):
            raise StatementError("balance_mismatch",
                                 "The running balance does not add up, so rows may be missing or misread. Nothing was imported.")
    for i, r in enumerate(rows):
        r.seq = i
    return Statement(bank, last4, holder, sha, rows)


def _adds_up(rows: list[Row]) -> bool:
    signed = lambda r: Decimal(r.amount) * (1 if r.direction == "credit" else -1)
    return all(Decimal(a.balance) + signed(b) == Decimal(b.balance) for a, b in zip(rows, rows[1:]))


def _identify(head: str) -> tuple[str, str, str]:
    # The IFSC prefix names the bank; free text may mention other banks.
    if re.search(r"\bUTIB0", head) or re.search(r"axis (bank|account)", head, re.I):
        bank = "AXIS"
    elif re.search(r"\bSBIN0", head) or re.search(r"state bank of india|\bSBI\b", head, re.I):
        bank = "SBI"
    else:
        raise StatementError("unknown_bank", "This does not look like an SBI or Axis statement.")
    m = re.search(r"(?:account|a/c)\s*(?:no|number)?\.?\s*[:\-_ ]+\s*([\dXx*]{6,20})\b", head, re.I)
    if not m or not m.group(1)[-4:].isdigit():
        raise StatementError("no_account", "The account number was not found in this statement.")
    name = re.search(r"^\s*(?:account\s+)?name\s*[:\- ]+(.+)$", head, re.I | re.M)
    return bank, m.group(1)[-4:], _s(name.group(1))[:80] if name else ""
