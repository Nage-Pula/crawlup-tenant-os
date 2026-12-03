"""Field extractors. Pure functions over OCR lines (a list of strings), so they are tested with plain text and no OCR engine.

Privacy: no function here returns a full Aadhaar, PAN or licence number. raw_lines are masked before they leave."""
import re
from datetime import date
from decimal import Decimal, InvalidOperation

from .masking import AADHAAR_RE, DL_RE, PAN_RE, last4_of, mask_ids, mask_lines

# ---------------------------------------------------------------- payment screenshots

UTR_LABEL = re.compile(
    r"(?:UPI\s*(?:Ref(?:erence)?|Transaction)\.?\s*(?:No\.?|Number|ID|Id)?|UTR(?:\s*(?:No\.?|Number))?|Transaction\s*(?:ID|Id|Ref\.?(?:erence)?\s*(?:No\.?|Number)?)|Txn\.?\s*(?:ID|Id)|Ref(?:erence)?\.?\s*(?:No\.?|Number|ID)|RRN)"
    r"\s*[:\-#.]?\s*(\d[\d ]{9,18}\d)",
    re.IGNORECASE,
)
# A UPI id (VPA) such as owner@okicici. An email address has a dot in the part after the @, a VPA does not.
UPI_ID_RE = re.compile(r"(?<![\w.@-])([A-Za-z0-9][\w.\-]{1,63}@[A-Za-z][A-Za-z0-9]{1,29})(?![\w.@-])")
BARE_12 = re.compile(r"(?<!\d)(\d{12})(?!\d)")
AMOUNT_RE = re.compile(r"(?:₹|Rs\.?|INR|Rupees?)\s*([0-9][0-9,]*(?:\.\d{1,2})?)", re.IGNORECASE)
AMOUNT_HINT = re.compile(r"paid|sent|amount|debited|transferred|payment", re.IGNORECASE)
FAIL_WORDS = re.compile(r"\b(failed|failure|declined|rejected|unsuccessful|reversed)\b", re.IGNORECASE)
PENDING_WORDS = re.compile(r"\b(pending|processing|in progress|awaiting)\b", re.IGNORECASE)
SUCCESS_WORDS = re.compile(r"\b(paid|completed|successful(?:ly)?|success|debited|sent)\b", re.IGNORECASE)


def to_paise(text: str):
    try:
        v = Decimal(text.replace(",", ""))
    except InvalidOperation:
        return None
    p = int((v * 100).to_integral_value())
    return p if 0 < p < 10**12 else None


def mean_conf(confs):
    confs = [c for c in confs if c is not None]
    return round(sum(confs) / len(confs), 3) if confs else 0.0


def extract_payment(lines, ocr_conf=0.9):
    text = "\n".join(lines)
    utr, utr_conf = None, 0.0
    for m in UTR_LABEL.finditer(text):
        digits = re.sub(r"\D", "", m.group(1))
        if len(digits) == 12:
            utr, utr_conf = digits, 0.95
            break
    if utr is None:
        found = BARE_12.findall(text)
        if len(found) == 1:
            utr, utr_conf = found[0], 0.55

    amount, amount_conf = None, 0.0
    cands = []
    for i, line in enumerate(lines):
        for m in AMOUNT_RE.finditer(line):
            p = to_paise(m.group(1))
            if p:
                hinted = bool(AMOUNT_HINT.search(line) or (i > 0 and AMOUNT_HINT.search(lines[i - 1])))
                cands.append((p, hinted))
    if cands:
        hinted = [c for c in cands if c[1]]
        amount = (hinted or cands)[0][0]
        amount_conf = 0.9 if hinted else 0.7

    if FAIL_WORDS.search(text):
        status, status_conf = "failed", 0.9
    elif PENDING_WORDS.search(text):
        status, status_conf = "pending", 0.85
    elif SUCCESS_WORDS.search(text):
        status, status_conf = "success", 0.9
    else:
        status, status_conf = "unknown", 0.3

    upi_id = None
    for m in UPI_ID_RE.finditer(text):
        upi_id = m.group(1)
        break

    oc = ocr_conf if ocr_conf is not None else 0.9
    conf = {
        "utr_number": round(utr_conf * oc, 3),
        "extracted_amount_paise": round(amount_conf * oc, 3),
        "status_detected": round(status_conf * oc, 3),
    }
    conf["overall"] = min(conf["utr_number"], conf["extracted_amount_paise"])
    return {
        "utr_number": utr,
        "extracted_amount_paise": amount,
        "upi_id": upi_id,
        "status_detected": status,
        "confidence": conf,
        "raw_lines": mask_lines(lines),
    }


# ---------------------------------------------------------------- ID cards

DOB_RE = re.compile(r"(\d{2})[/\-.](\d{2})[/\-.](\d{4})")
NAME_FLOOR = 0.6  # a name below this confidence is returned blank so the owner types it
STOPWORDS = re.compile(
    r"\b(?:INCOME\s*TAX|DEPARTMENT|DEPT|GOVT|GOVERNMENT|OF\s+INDIA|INDIA|BHARAT|PERMANENT|ACCOUNT|NUMBER|CARD|SIGNATURE|DATE\s+OF\s+BIRTH|"
    r"D\.?O\.?B|YEAR\s+OF\s+BIRTH|YOB|BIRTH|FATHER|MOTHER|HUSBAND|GUARDIAN|NAME|MALE|FEMALE|TRANSGENDER|UNIQUE|IDENTIFICATION|AUTHORITY|"
    r"AADHAAR|AADHAR|UIDAI|VID|ADDRESS|ENROLMENT|ENROLLMENT|HELP|WWW|DRIVING|LICEN[CS]E|UNION|TRANSPORT|VALID|ISSUE|CLASS|VEHICLE|YEAR)\b"
    r"|\b[SDWC]/[OD]\b|\bS/D/W\b",
    re.IGNORECASE,
)
LABEL_NAME = re.compile(r"^\s*(?:name|nm)\b\s*[:\-]?\s*", re.IGNORECASE)
RELATIVE = re.compile(r"father|mother|husband|guardian|\b[sdwc]/[od]\b|s/d/w", re.IGNORECASE)
ANCHOR_AADHAAR = re.compile(r"\bdob\b|d\.o\.b|birth|\byob\b|\b(?:male|female|transgender)\b", re.IGNORECASE)


def _title(name: str) -> str:
    return " ".join(w.capitalize() for w in re.sub(r"\s+", " ", name).strip().split(" "))


def _norm_lines(lines):
    out = []
    for raw in lines:
        t = re.sub(r"\s+", " ", str(raw)).strip()
        if len(t) > 1:
            out.append(t)
    return out


def _clean_name(line: str):
    """A plausible Latin-script person name from one line, or None. Labels are not stripped here."""
    if any(ord(c) > 127 and c.isalpha() for c in line):  # local-language duplicate
        return None
    if any(c.isdigit() for c in line) or STOPWORDS.search(line):
        return None
    t = re.sub(r"[^A-Za-z .'\-]", " ", line)
    t = re.sub(r"\s+", " ", t).strip(" .'-")
    words = t.split(" ") if t else []
    letters = sum(c.isalpha() for c in t)
    if letters < 2 or not 1 <= len(words) <= 5:
        return None
    if letters < 0.8 * len(re.sub(r"\s", "", line)):  # mostly noise symbols
        return None
    if not any(sum(c.isalpha() for c in w) >= 2 for w in words):
        return None
    for w in words:
        core = re.sub(r"[^A-Za-z]", "", w)
        if len(core) >= 3 and not re.search(r"[AEIOUYaeiouy]", core):
            return None
    return t


def pick_name(lines, kind: str):
    """Deterministic, anchored name choice. Returns (name, rule_confidence); ("", 0.0) when nothing is trustworthy."""
    ls = _norm_lines(lines)
    cand = rule = None
    # 1. a "Name" label: the same line, else the next line (never a father or mother label)
    for i, line in enumerate(ls):
        if RELATIVE.search(line) or not LABEL_NAME.match(line):
            continue
        rest = LABEL_NAME.sub("", line).strip()
        cand = _clean_name(rest) if rest else None
        if not cand and i + 1 < len(ls) and not RELATIVE.search(ls[i + 1]):
            cand = _clean_name(ls[i + 1])
        if cand:
            rule = 0.85
            break
    # 2. PAN: the clean line just above the father label
    if not cand and kind == "pan":
        for i, line in enumerate(ls):
            if re.search(r"father|\bs/o\b", line, re.IGNORECASE):
                for j in range(i - 1, max(-1, i - 3), -1):
                    cand = _clean_name(ls[j])
                    if cand:
                        rule = 0.8
                        break
                break
    # 3. Aadhaar and others: the nearest clean line above the DOB, year of birth or gender line
    if not cand and kind != "pan":
        for i, line in enumerate(ls):
            if ANCHOR_AADHAAR.search(line):
                for j in range(i - 1, max(-1, i - 4), -1):
                    cand = _clean_name(ls[j])
                    if cand:
                        rule = 0.8
                        break
                break
    # 4. PAN with no label or anchor: the first clean line, only if it has two or more words
    if not cand and kind == "pan":
        for line in ls:
            c = _clean_name(line)
            if c and len(c.split()) >= 2:
                cand, rule = c, 0.7
                break
    if not cand:
        return "", 0.0
    if len(cand.split()) < 2:
        rule = min(rule, 0.5)  # one word is rarely a full name: below the floor unless the owner confirms
    if cand.isupper():
        cand = _title(cand)
    return cand, rule


def detect_id_type(text: str) -> str:
    low = text.lower()
    if "income tax" in low or "permanent account" in low or PAN_RE.search(text.upper()):
        return "pan"
    if "driving licen" in low or "driving licence" in low or DL_RE.search(text.upper()) and "licen" in low:
        return "driving_licence"
    if "aadhaar" in low or "aadhar" in low or "uidai" in low or "आधार" in text or AADHAAR_RE.search(text):
        return "aadhaar"
    if DL_RE.search(text.upper()):
        return "driving_licence"
    return "unknown"


def extract_id_card(lines, ocr_conf=0.9):
    """Returns the id type, full_name, id_last4 and dob. The full number is read here and never returned."""
    text = "\n".join(lines)
    kind = detect_id_type(text)
    number = None
    if kind == "aadhaar":
        m = AADHAAR_RE.search(text)
        number = "".join(g for g in m.groups() if g) if m else None
        if number and len(number) == 16:  # a VID is not the Aadhaar number: do not offer its tail as one
            number = None
    elif kind == "pan":
        m = PAN_RE.search(text.upper())
        number = m.group(0) if m else None
    elif kind == "driving_licence":
        m = DL_RE.search(text.upper())
        number = m.group(0) if m else None
    last4 = last4_of(number) if number else None

    dob = None
    for i, line in enumerate(lines):
        m = DOB_RE.search(line)
        if m and re.search(r"dob|birth|d\.o\.b", line + (lines[i - 1] if i else ""), re.IGNORECASE):
            d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
            try:
                dob = date(y, mo, d).isoformat()
            except ValueError:
                pass
            break

    name, name_rule = pick_name(lines, kind)

    oc = ocr_conf if ocr_conf is not None else 0.9
    if name and name_rule * oc < NAME_FLOOR:
        name, name_rule = "", 0.0
    conf = {
        "id_type": round((0.9 if kind != "unknown" else 0.2) * oc, 3),
        "full_name": round(name_rule * oc, 3) if name else 0.0,
        "id_last4": round((0.9 if last4 else 0.0) * oc, 3),
        "dob": round((0.85 if dob else 0.0) * oc, 3),
    }
    found = [conf[k] for k in ("full_name", "id_last4") if conf[k]]
    conf["overall"] = min(found) if found else 0.0
    # No raw lines: an ID card is never echoed back.
    return {"id_type": kind, "full_name": name, "id_last4": last4, "dob": dob, "confidence": conf}


# ---------------------------------------------------------------- utility bills

BILL_AMOUNT_LABEL = re.compile(
    r"(?:net\s*(?:amount\s*)?payable|amount\s*payable|total\s*amount\s*due|total\s*amount\s*payable|net\s*amount|bill\s*amount|amount\s*due|total\s*due|payable\s*amount|current\s*bill|total\s*bill|pay\s*by\s*due\s*date|amount\s*to\s*be\s*paid)"
    r"[^0-9\n]{0,40}?(?:₹|Rs\.?|INR)?\s*([0-9][0-9,]*(?:\.\d{1,2})?)",
    re.IGNORECASE,
)
DUE_RE = re.compile(r"(?:due\s*date|last\s*date(?:\s*of\s*payment)?|pay\s*(?:on\s*or\s*)?before|payment\s*due)[^0-9A-Za-z\n]{0,15}([0-9]{1,2}[\s/\-.][0-9A-Za-z]{2,9}[\s/\-.,]*[0-9]{2,4})", re.IGNORECASE)
UNITS_RE = re.compile(r"(?:units?\s*consumed|consumption|total\s*units|energy\s*consumed|kwh\s*consumed|units\s*\(kwh\)|kl\s*consumed|usage)[^0-9\n]{0,25}([0-9]{1,6}(?:\.\d{1,2})?)", re.IGNORECASE)
CONSUMER_RE = re.compile(r"(?:consumer\s*(?:no|number|id)|service\s*(?:connection\s*)?(?:no|number)|k\s*number|account\s*(?:no|number)|ca\s*(?:no|number)|usc\s*no|connection\s*id)\.?[^0-9A-Za-z\n]{0,12}([0-9A-Za-z][0-9A-Za-z\-/]{5,19})", re.IGNORECASE)
MONTHS = {m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}
BILLERS = [
    ("BESCOM", r"bescom|bangalore electricity"), ("TSSPDCL", r"tsspdcl|southern power distribution.*telangana"), ("TSNPDCL", r"tsnpdcl"),
    ("APSPDCL", r"apspdcl"), ("APEPDCL", r"apepdcl"), ("MSEDCL", r"msedcl|mahavitaran|maharashtra state electricity"),
    ("BSES", r"bses"), ("Tata Power", r"tata\s*power"), ("TNEB", r"tneb|tangedco|tamil nadu electricity|tnpdcl"),
    ("KSEB", r"kseb|kerala state electricity"), ("Adani Electricity", r"adani\s*electricity"), ("CESC", r"cesc"),
    ("UPPCL", r"uppcl|pvvnl|mvvnl|dvvnl|puvvnl"), ("MGVCL", r"mgvcl|ugvcl|dgvcl|pgvcl"), ("HESCOM", r"hescom"), ("GESCOM", r"gescom"),
    ("MESCOM", r"mescom"), ("CHESCOM", r"chescom"), ("BWSSB", r"bwssb|bangalore water"), ("HMWSSB", r"hmwssb|hyderabad metropolitan water"),
    ("Delhi Jal Board", r"delhi jal"), ("MCGM Water", r"brihanmumbai|mcgm"),
]


def parse_date(s: str):
    s = s.strip().replace(",", " ")
    m = re.match(r"^(\d{1,2})[\s/\-.]+(\d{1,2})[\s/\-.]+(\d{2,4})$", s)
    if m:
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        m = re.match(r"^(\d{1,2})[\s/\-.]+([A-Za-z]{3,9})[\s/\-.]+(\d{2,4})$", s)
        if not m or m.group(2)[:3].lower() not in MONTHS:
            return None
        d, mo, y = int(m.group(1)), MONTHS[m.group(2)[:3].lower()], int(m.group(3))
    if y < 100:
        y += 2000
    try:
        return date(y, mo, d).isoformat()
    except ValueError:
        return None


def extract_bill(lines, ocr_conf=0.9):
    text = "\n".join(lines)
    amount, amount_conf = None, 0.0
    labeled = [to_paise(m.group(1)) for m in BILL_AMOUNT_LABEL.finditer(text)]
    labeled = [p for p in labeled if p]
    if labeled:
        amount, amount_conf = labeled[0], 0.88
    else:
        syms = [to_paise(m.group(1)) for m in AMOUNT_RE.finditer(text)]
        syms = [p for p in syms if p]
        if syms:
            amount, amount_conf = max(syms), 0.5

    due, due_conf = None, 0.0
    m = DUE_RE.search(text)
    if m:
        due = parse_date(m.group(1))
        due_conf = 0.85 if due else 0.0

    units, units_conf = None, 0.0
    m = UNITS_RE.search(text)
    if m:
        try:
            units = int(round(float(m.group(1))))
            units_conf = 0.8
        except ValueError:
            pass

    consumer, consumer_conf = None, 0.0
    m = CONSUMER_RE.search(text)
    if m:
        consumer, consumer_conf = m.group(1).strip("-/"), 0.85

    biller = None
    low = text.lower()
    for name, pat in BILLERS:
        if re.search(pat, low):
            biller = name
            break

    oc = ocr_conf if ocr_conf is not None else 0.9
    conf = {
        "amount_paise": round(amount_conf * oc, 3), "due_date": round(due_conf * oc, 3), "units": round(units_conf * oc, 3),
        "consumer_no": round(consumer_conf * oc, 3), "biller_guess": round((0.8 if biller else 0.0) * oc, 3),
    }
    conf["overall"] = conf["amount_paise"]
    return {
        "amount_paise": amount, "due_date": due, "units": units, "consumer_no": consumer, "biller_guess": biller,
        "confidence": conf, "raw_lines": mask_lines(lines),
    }


# ---------------------------------------------------------------- agreements and notices

def extract_document(lines, ocr_conf=0.9):
    """Clean text blocks (paragraphs split on blank-ish gaps), with ID numbers masked in the text itself."""
    blocks, cur = [], []
    for line in lines:
        line = line.strip()
        if not line:
            if cur:
                blocks.append(" ".join(cur))
                cur = []
            continue
        cur.append(line)
        if line.endswith((".", ":", ";")) and len(" ".join(cur)) > 120:
            blocks.append(" ".join(cur))
            cur = []
    if cur:
        blocks.append(" ".join(cur))
    blocks = [mask_ids(re.sub(r"\s+", " ", b)) for b in blocks if b]
    text = "\n\n".join(blocks)
    return {"text": text, "blocks": blocks, "confidence": {"overall": round(0.85 * (ocr_conf if ocr_conf is not None else 0.9), 3)}}
