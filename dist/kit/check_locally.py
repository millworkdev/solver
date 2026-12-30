"""Run a check's labelled cases through the adapter, in this process.

    python check_locally.py --check customer_score_check.py

No account, key or network is needed. Each labelled case goes through the
same WSGI app you deploy, with keys generated for this run, so the verdict is
the one Millwork would receive. A structured case is sent again as model text
and must get exactly the same result. Cases marked ``"fault"`` inject a local
technical failure outside the candidate. Finally the quality scorer is
replaced (forced to 0, then 1) to confirm no hard verdict moves.

This checks your check's labelled expectations through the adapter. The Node
compatibility kit's deployed test checks the endpoint you put online.
Neither certifies that your check is correct. Exit status: 0 every case
passed, 1 a case failed, 2 the run was refused before testing.
"""

from __future__ import annotations

import argparse
import io
import json
import secrets
import sys
from typing import Any, Callable

from millwork_output_check import authenticated_access, create_output_check_wsgi_app
from serve import load_check


def _post(app: Callable, key: str, candidate: Any) -> tuple[int, dict]:
    body = json.dumps({"candidate": candidate}).encode("utf-8")
    environ = {
        "REQUEST_METHOD": "POST",
        "CONTENT_LENGTH": str(len(body)),
        "HTTP_AUTHORIZATION": f"Bearer {key}",
        "wsgi.input": io.BytesIO(body),
    }
    captured: dict = {}

    def start_response(status: str, headers: list) -> None:
        captured["status"] = int(status.split(" ", 1)[0])

    payload = b"".join(app(environ, start_response))
    return captured["status"], json.loads(payload)


def _matches(status: int, body: dict, expect: dict) -> str | None:
    if "technical_failure" in expect:
        wanted = expect["technical_failure"]["status"]
        if status != wanted:
            return f"expected HTTP {wanted}, got HTTP {status}"
        if "is_correct" in body or "quality_score" in body:
            return "a technical failure must not carry a verdict"
        return None
    if status != 200:
        return f"expected HTTP 200, got HTTP {status}"
    if body.get("is_correct") is not expect["is_correct"]:
        return f"expected is_correct {expect['is_correct']}, got {body.get('is_correct')}"
    bounds = expect.get("quality_score") or {}
    if "min" in bounds and body["quality_score"] < bounds["min"]:
        return f"expected quality_score at least {bounds['min']}, got {body['quality_score']}"
    if "max" in bounds and body["quality_score"] > bounds["max"]:
        return f"expected quality_score at most {bounds['max']}, got {body['quality_score']}"
    for anchor, wanted in (expect.get("anchor_results") or {}).items():
        if (body.get("anchor_results") or {}).get(anchor) is not wanted:
            return f"expected anchor {anchor} to be {wanted}"
    return None


def _validate_cases(cases: Any) -> list[dict]:
    if not isinstance(cases, list) or not cases:
        raise ValueError("Supply labelled_cases: candidates from your own check with the verdict each should get.")
    verdicts = {case.get("expect", {}).get("is_correct") for case in cases if "fault" not in case}
    if True not in verdicts or False not in verdicts:
        raise ValueError("Supply at least one labelled case your check passes and one it rejects.")
    for case in cases:
        if case.get("fault") not in (None, "check_throws", "invalid_result"):
            raise ValueError(f"Labelled case {case.get('id')} has an unsupported local-only fault.")
    return cases


def run_labelled_cases(check: Any) -> list[dict]:
    """Returns one outcome per case: {id, outcome, reason?}."""
    cases = _validate_cases(getattr(check, "labelled_cases", None))
    key = f"local-{secrets.token_urlsafe(24)}"
    access = authenticated_access([key])

    def serve(run_hard_check: Callable, score_quality: Callable) -> Callable:
        return create_output_check_wsgi_app(access=access, run_hard_check=run_hard_check, score_quality=score_quality)

    def throws(_candidate: Any) -> Any:
        raise RuntimeError("local-only injected dependency failure")

    primary = serve(check.run_hard_check, check.score_quality)
    outcomes = []
    verdicts: dict[str, Any] = {}
    for case in cases:
        if case.get("fault") == "check_throws":
            app = serve(throws, lambda _candidate: 0.5)
        elif case.get("fault") == "invalid_result":
            app = serve(lambda _candidate: {"is_correct": "invalid"}, lambda _candidate: 0.5)
        else:
            app = primary
        status, body = _post(app, key, case["candidate"])
        if "fault" not in case:
            verdicts[case["id"]] = body.get("is_correct")
        reason = _matches(status, body, case["expect"])
        outcomes.append({"id": f"labelled.{case['id']}", "outcome": "passed" if reason is None else "failed", **({"reason": reason} if reason else {})})
        if "fault" not in case and isinstance(case["candidate"], (dict, list)):
            # The same output as model text must get the same full result,
            # quality score and named results included, as Millwork may send
            # either form. Checked here, where the check is deterministic.
            text_status, text_body = _post(app, key, json.dumps(case["candidate"]))
            mismatch = _matches(text_status, text_body, case["expect"]) or (
                None if (text_status, text_body) == (status, body)
                else "the same output as model text and as agent JSON got different results"
            )
            outcomes.append({
                "id": f"mapping.model_text_matches_agent_json.{case['id']}",
                "outcome": "passed" if mismatch is None else "failed",
                **({"reason": mismatch} if mismatch else {}),
            })

    mismatches = []
    for forced in (0, 1):
        app = serve(check.run_hard_check, lambda _candidate, forced=forced: forced)
        for case in cases:
            if "technical_failure" in case["expect"]:
                continue
            _status, body = _post(app, key, case["candidate"])
            if body.get("is_correct") is not verdicts.get(case["id"]):
                mismatches.append(f"{case['id']} with quality forced to {forced}")
    outcomes.append({
        "id": "judge.noninterference",
        "outcome": "passed" if not mismatches else "failed",
        **({"reason": "is_correct changed for " + ", ".join(mismatches)} if mismatches else {}),
    })
    return outcomes


def main() -> int:
    parser = argparse.ArgumentParser(description="Run a check's labelled cases through the adapter locally.")
    parser.add_argument("--check", required=True)
    parser.add_argument("--json", action="store_true")
    options = parser.parse_args()
    try:
        outcomes = run_labelled_cases(load_check(options.check))
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 2
    passed = all(entry["outcome"] == "passed" for entry in outcomes)
    if options.json:
        print(json.dumps({"passed": passed, "cases": outcomes}, indent=2))
    else:
        for entry in outcomes:
            print(f"{'PASS' if entry['outcome'] == 'passed' else 'FAIL'}  {entry['id']}")
            if "reason" in entry:
                print(f"      {entry['reason']}")
        print(f"\n{sum(entry['outcome'] == 'passed' for entry in outcomes)} passed, "
              f"{sum(entry['outcome'] == 'failed' for entry in outcomes)} failed.")
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
