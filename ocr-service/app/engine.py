"""OCR engines behind one function. PaddleOCR is primary, then pytesseract, then EasyOCR. Loaded lazily, once.

read_lines(gray_image) returns a list of (text, confidence 0..1) in reading order. Raw text is never logged here."""
import threading

_lock = threading.Lock()
_state = {"name": None, "obj": None, "tried": False, "error": None}


def _load():
    with _lock:
        if _state["tried"]:
            return
        _state["tried"] = True
        errors = []
        try:
            from paddleocr import PaddleOCR  # type: ignore

            _state.update(name="paddleocr", obj=PaddleOCR(use_angle_cls=True, lang="en", show_log=False))
            return
        except Exception as e:  # noqa: BLE001
            errors.append(f"paddleocr: {type(e).__name__}")
        try:
            import pytesseract  # type: ignore

            pytesseract.get_tesseract_version()
            _state.update(name="pytesseract", obj=pytesseract)
            return
        except Exception as e:  # noqa: BLE001
            errors.append(f"pytesseract: {type(e).__name__}")
        try:
            import easyocr  # type: ignore

            _state.update(name="easyocr", obj=easyocr.Reader(["en"], gpu=False, verbose=False))
            return
        except Exception as e:  # noqa: BLE001
            errors.append(f"easyocr: {type(e).__name__}")
        _state["error"] = "; ".join(errors)


def status() -> dict:
    return {"engine": _state["name"], "loaded": _state["obj"] is not None, "tried": _state["tried"], "error": _state["error"]}


def warm_up() -> dict:
    _load()
    return status()


def available() -> bool:
    _load()
    return _state["obj"] is not None


def _group_rows(items):
    """Join word boxes of one visual row into a line. items: (x, y, h, text, conf)."""
    items.sort(key=lambda t: (t[1], t[0]))
    rows, cur, cur_y = [], [], None
    for it in items:
        if cur_y is None or abs(it[1] - cur_y) <= max(8, it[2] * 0.6):
            cur.append(it)
            cur_y = it[1] if cur_y is None else cur_y
        else:
            rows.append(cur)
            cur, cur_y = [it], it[1]
    if cur:
        rows.append(cur)
    out = []
    for r in rows:
        r.sort(key=lambda t: t[0])
        out.append((" ".join(t[3] for t in r), sum(t[4] for t in r) / len(r)))
    return out


def read_lines(gray):
    _load()
    name, obj = _state["name"], _state["obj"]
    if obj is None:
        raise RuntimeError("no OCR engine is available")
    if name == "paddleocr":
        res = obj.ocr(gray, cls=True)
        items = []
        for page in res or []:
            for box, (text, conf) in page or []:
                xs = [p[0] for p in box]
                ys = [p[1] for p in box]
                items.append((min(xs), min(ys), max(ys) - min(ys), text, float(conf)))
        return _group_rows(items)
    if name == "pytesseract":
        d = obj.image_to_data(gray, output_type=obj.Output.DICT, config="--psm 6")
        items = []
        for i, t in enumerate(d["text"]):
            if t.strip() and float(d["conf"][i]) >= 0:
                items.append((d["left"][i], d["top"][i], d["height"][i], t, float(d["conf"][i]) / 100.0))
        return _group_rows(items)
    res = obj.readtext(gray)
    items = []
    for box, text, conf in res:
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        items.append((min(xs), min(ys), max(ys) - min(ys), text, float(conf)))
    return _group_rows(items)
