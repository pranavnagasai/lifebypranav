"""Labels derived from bank narration text."""
import re

FALLBACK = {"debit": "Other", "credit": "Other income"}


def _matches(word: str, text: str) -> bool:
    """Short words must match whole ("ola" is not "cola"); longer ones may be a prefix ("zepto" in "ZEPTONOW")."""
    end = "" if len(word) >= 5 else r"(?![a-z])"
    return bool(re.search(r"(?<![a-z])" + re.escape(word) + end, text))


def category(narration: str, direction: str, groups: list[tuple[str, str, str]]) -> str:
    """groups: (kind, name, comma-separated words) in the owner's order."""
    kind, text = ("expense" if direction == "debit" else "income"), narration.lower()
    for k, name, words in groups:
        if k == kind and any(_matches(w.strip(), text) for w in words.lower().split(",") if w.strip()):
            return name
    return FALLBACK[direction]


def flow(direction: str, narration: str) -> str:
    if direction == "debit":
        return "expense"  # rule from the owner: everything that goes out is spending
    return "refund" if re.match(r"\s*(rev[. ]|reversal|refund)|.*\brefund\b", narration, re.I) else "income"


def _upi(narration: str) -> list[str] | None:
    p = [x.strip() for x in narration.split("/")]
    i = next((i for i, x in enumerate(p) if re.fullmatch(r"\d{12}", x)), None)
    return p[i + 1:] if i is not None and re.search(r"\bupi\b", narration, re.I) and len(p) > i + 1 else None


def merchant(narration: str) -> str:
    parts = _upi(narration)
    if parts and parts[0]:
        return parts[0].title()
    if m := re.match(r"(?:ECOM PUR|POS|PUR)\s*/\s*([^/]+)", narration, re.I):
        return m.group(1).strip().title()
    return narration[:60]


def looks_like_own_transfer(narration: str, holder: str) -> bool:
    """UPI payee name matches the account holder. UPI cuts names short, so compare by prefix."""
    parts = _upi(narration)
    words = lambda s: [w for w in re.findall(r"[a-z]+", s.lower())]
    own, payee = words(holder), words(parts[0]) if parts else []
    if len(own) < 2 or len(payee) < 2:
        return False
    return all(any(o.startswith(p) or p.startswith(o) for o in own) for p in payee) and sum(len(p) > 2 for p in payee) >= 2
