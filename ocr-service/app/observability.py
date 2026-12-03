"""Sentry for the OCR service: errors, traces and logs. Starts only when OCR_SENTRY_DSN is set. Scans carry ID cards and receipts, so no
request body, header, cookie, query string, image, extracted text or local variable ever leaves the process, and anything that looks
like a secret, an Aadhaar number or a 12 digit UTR is replaced. The FastAPI and logging integrations switch on by themselves."""
import os
import re

try:  # the service reads ocr-service/.env when PM2 starts it
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:  # pragma: no cover
    pass

_SECRET_KEY = re.compile(r"password|passwd|secret|token|totp|otp|authorization|cookie|api[-_]?key|aadhaar|aadhar|internal|utr|upi|ocr_text|id_number|(^|[._-])(raw|text|lines|extracted|image|file|pan)($|[._-])", re.I)
_AADHAAR = re.compile(r"\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b")
_BEARER = re.compile(r"Bearer\s+[\w.~+/=-]{8,}", re.I)


def _clean(value, depth=0):
    if isinstance(value, str):
        return _BEARER.sub("Bearer [token]", _AADHAAR.sub("[aadhaar]", value))
    if depth > 6:
        return "[deep]"
    if isinstance(value, dict):
        return {k: ("[redacted]" if _SECRET_KEY.search(str(k)) else _clean(v, depth + 1)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_clean(v, depth + 1) for v in value]
    return value


def before_send(event, hint):
    request = event.get("request")
    if request:
        for key in ("data", "cookies", "headers", "query_string"):
            request.pop(key, None)
    return _clean(event)


_DROP_SPAN_KEY = re.compile(r"query|body|cookie|header|param|form|file", re.I)


def _no_query(value):
    return _clean(value.split("?")[0].split("#")[0]) if isinstance(value, str) else value


def _clean_span_data(data):
    if not isinstance(data, dict):
        return data
    out = {}
    for k, v in data.items():
        if _DROP_SPAN_KEY.search(str(k)) or _SECRET_KEY.search(str(k)):
            continue
        out[k] = _no_query(v) if re.search(r"(^|\.)(url|full|target|path)$", str(k), re.I) else _clean(v)
    return out


def before_send_transaction(event, hint):
    """Traces: route, status and timing only. No query, body, header or form data on the request or any span."""
    request = event.get("request")
    if request:
        for key in ("data", "cookies", "headers", "query_string"):
            request.pop(key, None)
        if request.get("url"):
            request["url"] = _no_query(request["url"])
    if isinstance(event.get("transaction"), str):
        event["transaction"] = _no_query(event["transaction"])
    trace = (event.get("contexts") or {}).get("trace")
    if trace and "data" in trace:
        trace["data"] = _clean_span_data(trace["data"])
    for span in event.get("spans") or []:
        if "description" in span:
            span["description"] = _no_query(span["description"])
        if "data" in span:
            span["data"] = _clean_span_data(span["data"])
    event["breadcrumbs"] = None
    return event


def before_send_log(log, hint):
    """Logs: body and attributes cleaned like events."""
    if isinstance(log.get("body"), str):
        log["body"] = _clean(log["body"])
    if isinstance(log.get("attributes"), dict):
        log["attributes"] = _clean_span_data_keep_codes(log["attributes"])
    return log


def _clean_span_data_keep_codes(attrs):
    out = {}
    for k, v in attrs.items():
        key = str(k)
        if key.endswith("status_code") or key.endswith("status.code"):
            out[key] = v
        elif _SECRET_KEY.search(key):
            out[key] = "[redacted]"
        else:
            out[key] = _clean(v)
    return out


def _sample_rate():
    try:
        rate = float(os.environ.get("OCR_SENTRY_TRACES_SAMPLE_RATE", "0.2"))
    except ValueError:
        return 0.2
    return min(1.0, max(0.0, rate))


def _traces_sampler(rate):
    def sampler(ctx):
        path = (ctx.get("asgi_scope") or {}).get("path", "")
        return 0.0 if path == "/health" else rate  # the load balancer probe is not worth a trace

    return sampler


def init_sentry():
    dsn = os.environ.get("OCR_SENTRY_DSN", "").strip()
    if not dsn or os.environ.get("PYTEST_CURRENT_TEST"):
        return False
    import sentry_sdk

    sentry_sdk.init(
        dsn=dsn,
        environment=os.environ.get("OCR_ENV", "production"),
        send_default_pii=False,
        include_local_variables=False,
        traces_sampler=_traces_sampler(_sample_rate()),
        enable_logs=True,
        before_send=before_send,
        before_send_transaction=before_send_transaction,
        before_send_log=before_send_log,
    )
    return True
