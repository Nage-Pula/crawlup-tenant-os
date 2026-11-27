import re

import pytest

from app import extractors as x
from app.masking import mask_ids

GPAY = ["Google Pay", "Paid to Ravi Stores", "₹ 12,500", "Payment successful", "5 Nov 2026, 10:42 AM",
        "UPI transaction ID", "432198765012", "From: HDFC Bank 1234"]
PHONEPE = ["PhonePe", "Payment Successful", "Paid ₹8,000.50", "Transaction ID T2611051042123456789", "UTR: 612345678901", "Debited from XXXX1234"]
PAYTM = ["Paytm", "Money sent successfully", "Rs. 15000", "UPI Ref No: 509876543210", "Sent to Anita Rao"]
BHIM = ["BHIM", "Transaction Completed", "Amount INR 6,500.00", "Transaction Ref. No. 301234567890", "Date 05/11/2026"]
FAILED = ["PhonePe", "Payment Failed", "₹2,000", "UTR: 612345678901"]
PENDING = ["Paytm", "Payment pending", "Rs 900", "UPI Ref No: 509876543210"]


@pytest.mark.parametrize("lines,utr,paise,status", [
    (GPAY, "432198765012", 1250000, "success"),
    (PHONEPE, "612345678901", 800050, "success"),
    (PAYTM, "509876543210", 1500000, "success"),
    (BHIM, "301234567890", 650000, "success"),
    (FAILED, "612345678901", 200000, "failed"),
    (PENDING, "509876543210", 90000, "pending"),
])
def test_payment(lines, utr, paise, status):
    r = x.extract_payment(lines, 0.95)
    assert r["utr_number"] == utr
    assert r["extracted_amount_paise"] == paise and isinstance(r["extracted_amount_paise"], int)
    assert r["status_detected"] == status
    assert r["confidence"]["utr_number"] > 0.8


def test_payment_unreadable():
    r = x.extract_payment(["blurry", "text"], 0.4)
    assert r["utr_number"] is None and r["extracted_amount_paise"] is None and r["status_detected"] == "unknown"


def test_payment_utr_with_spaces_and_wrong_length():
    assert x.extract_payment(["UTR 4321 9876 5012"], 0.9)["utr_number"] == "432198765012"
    assert x.extract_payment(["UTR: 43219876501"], 0.9)["utr_number"] is None


AADHAAR = ["Government of India", "Ravi Kumar Sharma", "DOB: 14/03/1994", "MALE", "4321 8765 9012"]
PAN = ["INCOME TAX DEPARTMENT", "GOVT. OF INDIA", "Permanent Account Number Card", "ABCDE1234F", "Name", "RAVI KUMAR SHARMA", "Father's Name", "SURESH SHARMA", "Date of Birth", "14/03/1994"]
DL = ["Union of India", "Driving Licence", "KA01 20110012345", "Name: ANITA RAO", "DOB: 02-07-1990"]


def _no_full_number(result):
    blob = repr(result)
    assert not re.search(r"\d{12}", blob)
    assert "ABCDE1234F" not in blob and "432187659012" not in blob and "4321 8765" not in blob
    assert "20110012345" not in blob and "KA01" not in blob


def test_id_aadhaar():
    r = x.extract_id_card(AADHAAR, 0.95)
    assert r["id_type"] == "aadhaar" and r["id_last4"] == "9012" and r["full_name"] == "Ravi Kumar Sharma" and r["dob"] == "1994-03-14"
    _no_full_number(r)


def test_id_pan():
    r = x.extract_id_card(PAN, 0.95)
    assert r["id_type"] == "pan" and r["id_last4"] == "234F" and r["full_name"] == "Ravi Kumar Sharma"
    _no_full_number(r)


def test_id_licence():
    r = x.extract_id_card(DL, 0.95)
    assert r["id_type"] == "driving_licence" and r["id_last4"] == "2345" and r["full_name"] == "Anita Rao" and r["dob"] == "1990-07-02"
    _no_full_number(r)


def test_id_unknown_has_no_number():
    r = x.extract_id_card(["hello", "world"], 0.9)
    assert r["id_type"] == "unknown" and r["id_last4"] is None


def test_masking_text():
    out = mask_ids("Tenant Aadhaar 4321 8765 9012 and PAN ABCDE1234F, DL KA01 20110012345.")
    assert "4321 8765" not in out and "ABCDE1234F" not in out and "20110012345" not in out
    assert "9012" in out and "234F" in out


BESCOM = ["BESCOM Bangalore Electricity Supply Company", "Consumer No: 1234567890", "Units Consumed 245", "Due Date: 18/11/2026", "Net Amount Payable Rs. 2,145.00"]
MSEDCL = ["MSEDCL Mahavitaran", "Consumer Number 170012345678", "Total Units 310", "Last Date of Payment 22-Nov-2026", "Total Amount Due ₹ 3,480"]


def test_bill_bescom():
    r = x.extract_bill(BESCOM, 0.9)
    assert (r["amount_paise"], r["due_date"], r["units"], r["consumer_no"], r["biller_guess"]) == (214500, "2026-11-18", 245, "1234567890", "BESCOM")


def test_bill_msedcl():
    r = x.extract_bill(MSEDCL, 0.9)
    assert (r["amount_paise"], r["due_date"], r["units"], r["consumer_no"], r["biller_guess"]) == (348000, "2026-11-22", 310, "170012345678", "MSEDCL")
    assert not re.search(r"\d{12}", repr(r["raw_lines"])), "raw lines are masked"


def test_document_masks_ids():
    r = x.extract_document(["Rental agreement between A and B.", "", "Tenant Aadhaar 4321 8765 9012.", "PAN ABCDE1234F"], 0.9)
    assert "4321 8765" not in r["text"] and "ABCDE1234F" not in r["text"] and "9012" in r["text"]


def test_id_aadhaar_with_dot_separators():
    r = x.extract_id_card(["Government of India", "Ravi Kumar Sharma", "DOB: 14/03/1994", "MALE", "4321.8765.9012"], 0.95)
    assert r["id_type"] == "aadhaar" and r["id_last4"] == "9012"
    assert "4321" not in repr(r)
    assert "4321" not in mask_ids("no 4321.8765.9012 here")
