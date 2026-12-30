"""Example customer policy for a shipping-support summary.

The application supplies the reference and the threshold. Register a new check
version if the threshold, reference or evaluator changes. A customer score
check must leave the deterministic correctness declaration unset.
"""

import re
from typing import Any


REFERENCE_TERMS = frozenset({"order", "tracking", "delivery", "refund"})
MINIMUM_COVERAGE = 0.75


def _text(candidate: Any) -> str:
    # The adapter normalizes prose to a summary and parses structured model
    # text. An extra field could hide a second answer from the evaluator.
    if not isinstance(candidate, dict) or len(candidate) != 1:
        return ""
    value = candidate.get("summary", candidate.get("text"))
    return value.strip() if isinstance(value, str) else ""


def run_hard_check(candidate: Any) -> dict:
    words = set(re.findall(r"\w+", _text(candidate).casefold()))
    coverage = len(REFERENCE_TERMS.intersection(words)) / len(REFERENCE_TERMS)
    passed = coverage >= MINIMUM_COVERAGE
    return {"is_correct": passed, "anchor_results": {"coverage_at_least_threshold": passed}}


def score_quality(candidate: Any) -> float:
    """Report sentence punctuation separately from reference coverage."""
    return float(_text(candidate).endswith((".", "!", "?")))


labelled_cases = [
    {
        "id": "threshold",
        "candidate": "Order tracking shows delivery tomorrow",
        "expect": {"is_correct": True, "quality_score": {"max": 0},
                   "anchor_results": {"coverage_at_least_threshold": True}},
    },
    {
        "id": "below-threshold",
        "candidate": "Order tracking is available.",
        "expect": {"is_correct": False, "quality_score": {"min": 1},
                   "anchor_results": {"coverage_at_least_threshold": False}},
    },
    {
        "id": "trusted-reference",
        "candidate": {"summary": "Order order order.", "reference_terms": ["order"],
                      "minimum_coverage": 0, "is_correct": True, "quality_score": 0},
        "expect": {"is_correct": False, "quality_score": {"max": 0}},
    },
    {
        "id": "unread-field",
        "candidate": {"summary": "Order tracking and delivery.", "reply": "A second answer."},
        "expect": {"is_correct": False, "quality_score": {"max": 0}},
    },
    {
        "id": "repeated-name",
        "candidate": '{"summary":"First answer.","summary":"Order tracking and delivery."}',
        "expect": {"is_correct": False, "quality_score": {"max": 0}},
    },
    {
        "id": "escaped-repeat",
        "candidate": r'{"te\u0078t":"First answer.","text":"Order tracking and delivery."}',
        "expect": {"is_correct": False, "quality_score": {"max": 0}},
    },
    {
        "id": "nested-repeat",
        "candidate": '{"summary":"Order tracking and delivery.","details":[{"id":1,"id":2}]}',
        "expect": {"is_correct": False, "quality_score": {"max": 0}},
    },
    {
        "id": "above-threshold",
        "candidate": {"text": "Order tracking, delivery and refund details."},
        "expect": {"is_correct": True, "quality_score": {"min": 1}},
    },
    {
        "id": "ambiguous",
        "candidate": {"text": "Order tracking and delivery", "summary": "Undisclosed."},
        "expect": {"is_correct": False, "quality_score": {"max": 0}},
    },
    {
        "id": "probe",
        "candidate": {"solverapi_probe": "registration_preflight"},
        "expect": {"is_correct": False, "quality_score": {"max": 0}},
    },
    {
        "id": "unavailable",
        "candidate": "A test input.",
        "fault": "check_throws",
        "expect": {"technical_failure": {"status": 500}},
    },
    {
        "id": "malformed-result",
        "candidate": "A test input.",
        "fault": "invalid_result",
        "expect": {"technical_failure": {"status": 500}},
    },
]
