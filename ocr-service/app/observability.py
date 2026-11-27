"""Sentry for the OCR service. Starts only when OCR_SENTRY_DSN is set. Scans carry ID cards and receipts, so no request body,
header, cookie or local variable ever leaves the process, and anything that looks like a secret or an Aadhaar number is replaced."""
import os
import re

try:  # the service reads ocr-service/.env when PM2 starts it
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:  # pragma: no cover
    pass

_SECRET_KEY = re.compile(r"password|passwd|secret|token|totp|otp|authorization|cookie|api[-_]?key|aadhaar|aadhar|internal", re.I)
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
        traces_sample_rate=0.0,
        before_send=before_send,
    )
    return True
