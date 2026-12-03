from app import observability as o


def test_log_scrub_keeps_status_code_and_hides_ids():
    log = o.before_send_log({"body": "scan UTR 123456789012 Bearer abcdefghijkl", "attributes": {"http.response.status_code": 200, "sentry.trace.parent_span_id": "ab", "x-internal-api-key": "k", "ocr_text": "t", "route": "payment"}}, {})
    assert "123456789012" not in log["body"] and "abcdefghijkl" not in log["body"]
    a = log["attributes"]
    assert a["http.response.status_code"] == 200 and a["sentry.trace.parent_span_id"] == "ab" and a["route"] == "payment"
    assert a["x-internal-api-key"] == "[redacted]" and a["ocr_text"] == "[redacted]"


def test_transaction_scrub_drops_query_body_and_headers():
    ev = {"transaction": "/extract/payment", "request": {"url": "http://h/extract/payment?k=1", "headers": {"x": 1}, "data": "bytes", "query_string": "k=1"},
          "spans": [{"description": "POST /x?a=1", "data": {"http.query": "a=1", "url.full": "http://h/x?a=1", "http.response.status_code": 200}}], "breadcrumbs": [1]}
    out = o.before_send_transaction(ev, {})
    assert out["request"] == {"url": "http://h/extract/payment"}
    assert out["spans"][0]["description"] == "POST /x"
    assert out["spans"][0]["data"] == {"url.full": "http://h/x", "http.response.status_code": 200}
    assert out["breadcrumbs"] is None


def test_sample_rate_default_and_clamp(monkeypatch):
    monkeypatch.delenv("OCR_SENTRY_TRACES_SAMPLE_RATE", raising=False)
    assert o._sample_rate() == 0.2
    monkeypatch.setenv("OCR_SENTRY_TRACES_SAMPLE_RATE", "5")
    assert o._sample_rate() == 1.0
    monkeypatch.setenv("OCR_SENTRY_TRACES_SAMPLE_RATE", "abc")
    assert o._sample_rate() == 0.2


def test_health_is_not_traced():
    assert o._traces_sampler(0.5)({"asgi_scope": {"path": "/health"}}) == 0.0
    assert o._traces_sampler(0.5)({"asgi_scope": {"path": "/extract/payment"}}) == 0.5
