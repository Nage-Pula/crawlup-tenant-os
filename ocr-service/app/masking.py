"""Masking of Indian ID numbers. Whatever leaves this service has at most the last 4 characters of an ID number."""
import re

# Aadhaar: 12 digits, usually in groups of 4. A 16 digit virtual ID (VID) is masked the same way.
AADHAAR_RE = re.compile(r"(?<!\d)(\d{4})[ .\-]?(\d{4})[ .\-]?(\d{4})(?:[ .\-]?(\d{4}))?(?!\d)")
# PAN: five letters, four digits, one letter.
PAN_RE = re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")
# Driving licence: state code, 2 digit RTO, then (optionally the year and) the serial, 11 to 13 digits.
DL_RE = re.compile(r"\b[A-Z]{2}[\- ]?\d{2}[\- ]?(?:\d{4}[\- ]?)?\d{7}\b")


def _tail(s: str, n: int = 4) -> str:
    return s[-n:]


def mask_aadhaar_match(m: "re.Match") -> str:
    digits = "".join(g for g in m.groups() if g)
    return "XXXX XXXX " + _tail(digits)


def mask_ids(text: str) -> str:
    """Replace every Aadhaar, PAN and licence number in the text by X's and the last 4."""
    if not text:
        return text
    text = DL_RE.sub(lambda m: "X" * 8 + _tail(re.sub(r"[^A-Z0-9]", "", m.group(0))), text)
    text = PAN_RE.sub(lambda m: "XXXXXX" + _tail(m.group(0)), text)
    text = AADHAAR_RE.sub(mask_aadhaar_match, text)
    return text


def mask_lines(lines):
    return [mask_ids(x) for x in lines]


def last4_of(number: str) -> str:
    return _tail(re.sub(r"[^A-Za-z0-9]", "", number or "").upper())
