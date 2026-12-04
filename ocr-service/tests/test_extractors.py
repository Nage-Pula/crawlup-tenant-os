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


# ---------------------------------------------------------------- name picker (fake data only)

PAN_REAL_LAYOUT = ["INCOME TAX DEPARTMENT", "Hrror", "GOVT. OF INDIA", "Permanent Account Number", "ZZZZZ9999Z", "Name", "ASHA DEVI TEST",
                   "Father's Name", "RAMESH TEST", "Date of Birth", "01/01/1990", "Signature"]
PAN_NO_LABEL = ["INCOME TAX DEPARTMENT", "Hrror", "ASHA DEVI TEST", "Father's Name", "RAMESH TEST", "ZZZZZ9999Z", "01/01/1990"]
AADHAAR_LAYOUT = ["Government of India", "Unique Identification Authority of India", "आशा देवी", "Asha Devi Test",
                  "DOB: 01/01/1990", "FEMALE", "9999 9999 9999", "Aadhaar - Aam Aadmi ka Adhikar"]
AADHAAR_YOB = ["Government of India", "Kamalesh Test", "Year of Birth : 1990", "Male", "9999 9999 9999"]


def test_name_pan_label_beats_header_noise():
    r = x.extract_id_card(PAN_REAL_LAYOUT, 0.95)
    assert r["id_type"] == "pan" and r["full_name"] == "Asha Devi Test" and r["id_last4"] == "999Z"


def test_name_pan_without_label_uses_father_anchor():
    assert x.extract_id_card(PAN_NO_LABEL, 0.95)["full_name"] == "Asha Devi Test"


def test_name_aadhaar_above_dob_skips_local_language():
    r = x.extract_id_card(AADHAAR_LAYOUT, 0.95)
    assert r["id_type"] == "aadhaar" and r["full_name"] == "Asha Devi Test"


def test_name_aadhaar_year_of_birth_and_male_inside_name():
    assert x.extract_id_card(AADHAAR_YOB, 0.95)["full_name"] == "Kamalesh Test"


@pytest.mark.parametrize("line", ["INCOME TAX DEPARTMENT", "GOVT. OF INDIA", "Permanent Account Number Card", "Date of Birth", "Father's Name",
                                  "Unique Identification Authority of India", "MALE", "9999 9999 9999", "ZZZZZ9999Z", "x"])
def test_name_rejects_headers_and_digits(line):
    assert x._clean_name(line) is None


def test_name_noisy_or_empty_input_is_blank_not_garbage():
    for lines in ([], ["Hrror"], ["INCOME TAX DEPARTMENT", "Hrror", "GOVT. OF INDIA", "ZZZZZ9999Z"], ["|||", "12", "~~ ~~"], ["Name", "Father's Name"]):
        r = x.extract_id_card(lines, 0.95)
        assert r["full_name"] == "" and r["confidence"]["full_name"] == 0.0


def test_name_low_confidence_is_blank():
    r = x.extract_id_card(PAN_REAL_LAYOUT, 0.5)
    assert r["full_name"] == "" and r["id_last4"] == "999Z" and r["id_type"] == "pan"


def test_payment_upi_id_is_read_and_an_email_is_not():
    r = x.extract_payment(["Paid to Sri Lakshmi", "rent.owner@okicici", "Rs 15,000", "UTR: 432198765012"], 0.95)
    assert r["upi_id"] == "rent.owner@okicici"
    assert x.extract_payment(["mail a.b@gmail.com", "Rs 5"], 0.9)["upi_id"] is None
    assert x.extract_payment(["blurry", "text"], 0.4)["upi_id"] is None


# ---- electricity sub meter

@pytest.mark.parametrize("lines,kwh", [
    (["kWh", "01234.5"], 1234),
    (["00456", "kWh"], 456),
    (["O1234.5 kWh"], 1234),
    (["0 1 2 3 4"], 1234),
    (["Energy 5678.9 kWh", "3200 imp/kWh", "Sl No 20230123456", "230V 50Hz"], 5678),
    (["Year 2023", "Class 1.0", "12345 kWh", "MSN 556677"], 12345),
])
def test_meter_reading(lines, kwh):
    r = x.extract_meter(lines, 0.95)
    assert r["reading_kwh"] == kwh and isinstance(r["reading_kwh"], int)
    assert 0 < r["confidence"] <= 1


def test_meter_ignores_constant_and_serial_only():
    r = x.extract_meter(["3200 imp/kWh", "Sl No 20230123456", "230V 50Hz"], 0.9)
    assert r["reading_kwh"] is None and r["confidence"] == 0.0 and r["candidates"] == []


def test_meter_unreadable():
    assert x.extract_meter(["blurry", "text"], 0.3)["reading_kwh"] is None
    assert x.extract_meter([], 0.0)["reading_kwh"] is None


def test_meter_ambiguous_lowers_confidence():
    clear = x.extract_meter(["01234 kWh"], 0.9)
    unsure = x.extract_meter(["01234 kWh", "05678 kWh"], 0.9)
    assert unsure["confidence"] < clear["confidence"]
