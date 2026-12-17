#!/usr/bin/env python3
"""Simple loader test program (single file, standard library only).

RUN COMMAND (the single documented command):
    python3 loader_test.py

CHECKS PERFORMED (fixed, named check ids):
    CHK-VALID-RECORDS   valid input     - two well-formed records are loaded
    CHK-EMPTY-INPUT     empty input     - empty payload yields zero loaded records
    CHK-MALFORMED-ROW   malformed input - a record missing a field raises LoadError
    CHK-DUPLICATE-ID    malformed input - a duplicate id is rejected with LoadError

OUTPUT FORMAT:
    One line per check id, exactly one of:
        <check-id>: PASS <detail>
        <check-id>: FAIL <detail>
    preceded by one TARGET line and one ASSUMPTIONS line, and followed by one
    overall verdict line:
        OVERALL: PASS <n>/<n> checks passed
        OVERALL: FAIL <k>/<n> checks failed

EXIT CODE MEANING:
    0 = all checks passed; non-zero (1) = at least one check failed.

ASSUMPTIONS (mission-declared, NOT a user-supplied loader contract):
    The expected values asserted by these checks are mission-declared
    assumptions, not requirements given by the user. No user-supplied loader
    contract was provided, so a stub loader stands in for the real loader and
    the findings concern the STUB ONLY, not the user's loader.

No network access, no browser, no server, no throughput/latency or
concurrency measurement: this program checks loader correctness only.
"""

import csv
import io
import sys


class LoadError(Exception):
    """Raised by the stub loader for malformed input."""


REQUIRED_FIELDS = ("id", "name", "amount")


def load_records(payload):
    """STUB loader: parse CSV text into a list of dicts.

    Assumed contract: a blank payload loads zero records; every non-empty row
    must carry id, name and amount; a missing field or a duplicate id raises
    LoadError. This stub stands in for the user's real loader.
    """
    text = payload.strip()
    if text == "":
        return []
    rows = list(csv.DictReader(io.StringIO(text)))
    out = []
    seen = set()
    for row in rows:
        for field in REQUIRED_FIELDS:
            if row.get(field) is None or str(row.get(field)).strip() == "":
                raise LoadError("missing field %r in row %r" % (field, row))
        rid = row["id"].strip()
        if rid in seen:
            raise LoadError("duplicate id %r" % rid)
        seen.add(rid)
        out.append({"id": rid, "name": row["name"].strip(), "amount": int(row["amount"])})
    return out


VALID_PAYLOAD = "id,name,amount\n1,alpha,10\n2,beta,20\n"
EMPTY_PAYLOAD = ""
MALFORMED_PAYLOAD = "id,name,amount\n1,alpha,10\n2,beta,\n"
DUPLICATE_PAYLOAD = "id,name,amount\n1,alpha,10\n1,beta,20\n"

CHECK_IDS = [
    "CHK-VALID-RECORDS",
    "CHK-EMPTY-INPUT",
    "CHK-MALFORMED-ROW",
    "CHK-DUPLICATE-ID",
]


def check_valid_records():
    expected = [
        {"id": "1", "name": "alpha", "amount": 10},
        {"id": "2", "name": "beta", "amount": 20},
    ]
    observed = load_records(VALID_PAYLOAD)
    if observed != expected:
        # explicit raise, not assert: assert is stripped under python -O and the check would pass vacuously
        raise AssertionError("expected %r, observed %r" % (expected, observed))
    return "valid input loaded %d records" % len(observed)


def check_empty_input():
    expected = []
    observed = load_records(EMPTY_PAYLOAD)
    if observed != expected:
        # explicit raise, not assert: assert is stripped under python -O and the check would pass vacuously
        raise AssertionError("expected %r, observed %r" % (expected, observed))
    return "empty input loaded %d records" % len(observed)


def check_malformed_row():
    expected_exc = LoadError
    try:
        observed = load_records(MALFORMED_PAYLOAD)
    except LoadError as exc:
        return "malformed input raised %s: %s" % (expected_exc.__name__, exc)
    except Exception as exc:  # noqa: BLE001 - any other error is a failure
        raise AssertionError(
            "expected %s, observed %s: %s" % (expected_exc.__name__, type(exc).__name__, exc)
        )
    raise AssertionError("expected %s, observed no exception (loaded %r)" % (expected_exc.__name__, observed))


def check_duplicate_id():
    expected_exc = LoadError
    try:
        observed = load_records(DUPLICATE_PAYLOAD)
    except LoadError as exc:
        return "duplicate id raised %s: %s" % (expected_exc.__name__, exc)
    except Exception as exc:  # noqa: BLE001
        raise AssertionError(
            "expected %s, observed %s: %s" % (expected_exc.__name__, type(exc).__name__, exc)
        )
    raise AssertionError("expected %s, observed no exception (loaded %r)" % (expected_exc.__name__, observed))


CHECKS = {
    "CHK-VALID-RECORDS": check_valid_records,
    "CHK-EMPTY-INPUT": check_empty_input,
    "CHK-MALFORMED-ROW": check_malformed_row,
    "CHK-DUPLICATE-ID": check_duplicate_id,
}


def main():
    print("TARGET: STUB loader (label: STUB) - these findings concern the STUB only, not the user's real loader")
    print("ASSUMPTIONS: asserted expected values are mission-declared assumptions, not a user-supplied loader contract")
    failures = 0
    for check_id in CHECK_IDS:
        try:
            detail = CHECKS[check_id]()
            print("%s: PASS %s" % (check_id, detail))
        except AssertionError as exc:
            failures += 1
            print("%s: FAIL %s" % (check_id, exc))
        except Exception as exc:  # noqa: BLE001
            failures += 1
            print("%s: FAIL unexpected error %s: %s" % (check_id, type(exc).__name__, exc))
    total = len(CHECK_IDS)
    if failures == 0:
        print("OVERALL: PASS %d/%d checks passed" % (total, total))
        return 0
    print("OVERALL: FAIL %d/%d checks failed" % (failures, total))
    return 1


if __name__ == "__main__":
    sys.exit(main())
