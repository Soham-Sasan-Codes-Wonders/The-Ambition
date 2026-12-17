"""Brief writers: template (default), local OpenAI-compatible server, Claude.

The AI providers only ever see the computed JSON for one company and are
told to narrate it, not to add facts. Their output is then checked by
verify.verify_brief; numbers that do not trace back to the data cause one
retry and then a fallback to the template brief.
"""

from __future__ import annotations

import json
import os
import re
import sys

import narrative

CLAUDE_MODEL = "claude-opus-5-5"

SYSTEM_PROMPT = """You write short, accurate briefs of a company's annual report (10-K) for a personal finance-education website.

You are given ONE company's data as JSON. Every figure in that JSON was computed from the company's SEC XBRL filings. Your job is to explain it, not to add to it.

Hard rules:
- Use ONLY numbers that appear in the input JSON. Prefer the pre-formatted strings in each item's "display" field and copy them exactly as given (same rounding, same units such as $177.6B, 12.3%).
- Do not compute new figures (no new sums, differences, ratios, per-day amounts or percentages that are not already in the input). Fiscal years such as FY2025 are fine.
- Do not mention any fact that is not in the input: no stock prices, no analyst estimates, no news, no guidance, no CEO names.
- No investment advice: never say buy, sell, hold, undervalued, overvalued, or what a reader should do.
- Risk factors: you may summarise the titles and "plain" notes given under risk_changes; do not quote numbers from them.

Write two versions:
- "plain": for a smart reader with no finance background, roughly grade-8 reading level. Short sentences, everyday words, explain what a number means for the business.
- "analyst": concise and technical, the way a sell-side note would phrase it (NII, efficiency ratio, ROE, y/y). Terse fragments are fine.

Return ONLY a JSON object, no markdown fences, no commentary, exactly this shape:
{"plain":   {"headline": "...", "summary": ["3-5 short bullets"], "what_changed": ["2-4 bullets"], "watch": ["1-3 bullets"]},
 "analyst": {"headline": "...", "summary": ["3-5 short bullets"], "what_changed": ["2-4 bullets"], "watch": ["1-3 bullets"]}}"""


def model_input(c: dict) -> dict:
    """The only thing the model sees: computed numbers with display strings."""
    def disp_metric(m):
        d = {"key": m["key"], "label": m["label"], "unit": m["unit"],
             "display": narrative.fmt_metric(m), "prior_display": narrative.fmt_metric(m, "prior"),
             "change_display": narrative.pct(m["change_pct"], True) if m["change_pct"] is not None else None,
             "value": m["value"], "prior": m["prior"], "change_pct": m["change_pct"]}
        return d

    def disp_ratio(r):
        return {"key": r["key"], "label": r["label"], "display": narrative.pct(r["value"]),
                "prior_display": narrative.pct(r["prior"]), "value": r["value"], "prior": r["prior"],
                "formula": r["formula_plain"]}

    rc = c["risk_changes"]
    return {
        "company": c["name"], "ticker": c["ticker"], "sector": c["sector"],
        "fiscal_year": c["fiscal_year"], "prior_fiscal_year": c["prior_fiscal_year"],
        "one_liner": c["one_liner"],
        "metrics": [disp_metric(m) for m in c["metrics"]],
        "ratios": [disp_ratio(r) for r in c["ratios"]],
        "flags": c["flags"],
        "risk_changes": {
            "available": rc.get("available", False),
            "new_count": rc.get("new_total", len(rc.get("new", []))) if rc.get("available") else None,
            "removed_count": rc.get("removed_total", len(rc.get("removed", []))) if rc.get("available") else None,
            "new": [{"title": x["title"], "plain": x["plain"]} for x in rc.get("new", [])],
            "removed": [{"title": x["title"]} for x in rc.get("removed", [])],
        },
    }


def user_prompt(c: dict, feedback: list[str] | None = None) -> str:
    msg = ("Here is the computed data for one company. Write the plain and analyst briefs as specified.\n\n"
           "<company_data>\n" + json.dumps(model_input(c), ensure_ascii=False, indent=1) + "\n</company_data>")
    if feedback:
        msg += ("\n\nYour previous draft used figures that are not in the data: " + ", ".join(feedback) +
                ". Rewrite the briefs using only the display strings provided.")
    return msg


def parse_json_text(text: str) -> dict | None:
    text = text.strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    start, end = text.find("{"), text.rfind("}")
    if start >= 0 and end > start:
        try:
            return json.loads(text[start:end + 1])
        except json.JSONDecodeError:
            return None
    return None


class ProviderError(RuntimeError):
    pass


class Refusal(ProviderError):
    pass


# ---------------------------------------------------------------------------
# Local (LM Studio or any OpenAI-compatible /v1/chat/completions server)
# ---------------------------------------------------------------------------

class LocalProvider:
    def __init__(self, model: str | None = None, dry_run: bool = False):
        import requests  # noqa: F401 - already a hard dependency

        self.base = os.environ.get("LM_STUDIO_BASE_URL", "").rstrip("/")
        if not self.base and not dry_run:
            raise ProviderError("set LM_STUDIO_BASE_URL (e.g. https://host/v1) for --provider local")
        self.headers = {"Content-Type": "application/json"}
        cid, csec = os.environ.get("CF_ACCESS_CLIENT_ID"), os.environ.get("CF_ACCESS_CLIENT_SECRET")
        if cid and csec:
            self.headers["CF-Access-Client-Id"] = cid
            self.headers["CF-Access-Client-Secret"] = csec
        self.model = model or (None if dry_run else self._first_model())
        self.label = f"local:{self.model or 'auto'}"

    def _first_model(self) -> str:
        import requests

        r = requests.get(f"{self.base}/models", headers=self.headers, timeout=30)
        r.raise_for_status()
        data = r.json().get("data") or []
        if not data:
            raise ProviderError("local server returned no models")
        return data[0]["id"]

    def request(self, c: dict, feedback=None) -> dict:
        return {
            "url": f"{self.base or '$LM_STUDIO_BASE_URL'}/chat/completions",
            "json": {
                "model": self.model or "<first model from GET /models>",
                "messages": [{"role": "system", "content": SYSTEM_PROMPT},
                             {"role": "user", "content": user_prompt(c, feedback)}],
                "temperature": 0.2,
                "max_tokens": 4000,
            },
        }

    def write(self, c: dict, feedback=None) -> dict:
        import requests

        req = self.request(c, feedback)
        r = requests.post(req["url"], headers=self.headers, json=req["json"], timeout=600)
        r.raise_for_status()
        text = r.json()["choices"][0]["message"]["content"] or ""
        # Some local reasoning models wrap thoughts in <think> tags.
        text = re.sub(r"<think>.*?</think>", "", text, flags=re.S)
        brief = parse_json_text(text)
        if brief is None:
            raise ProviderError("local model did not return parseable JSON")
        return brief


# ---------------------------------------------------------------------------
# Claude (official anthropic SDK)
# ---------------------------------------------------------------------------

class ClaudeProvider:
    def __init__(self, model: str | None = None, dry_run: bool = False):
        try:
            import anthropic  # lazy: template mode must not need this package
        except ImportError as exc:
            if dry_run:
                print("  (dry run) note: the 'anthropic' package is not installed; pip install anthropic", file=sys.stderr)
                anthropic = None
            else:
                raise ProviderError("pip install anthropic to use --provider claude") from exc
        self.anthropic = anthropic
        self.model = model or CLAUDE_MODEL
        self.label = f"claude:{self.model}"
        # Credentials: ANTHROPIC_API_KEY, or a profile from `ant auth login`.
        self.client = None if dry_run or anthropic is None else anthropic.Anthropic()

    def request(self, c: dict, feedback=None) -> dict:
        return {
            "model": self.model,
            "max_tokens": 16000,
            "output_config": {"effort": "medium"},
            "system": SYSTEM_PROMPT,
            "messages": [{"role": "user", "content": user_prompt(c, feedback)}],
        }

    def write(self, c: dict, feedback=None) -> dict:
        response = self.client.messages.create(**self.request(c, feedback))
        if response.stop_reason == "refusal":
            raise Refusal(f"model declined (stop_details={getattr(response, 'stop_details', None)})")
        if response.stop_reason == "max_tokens":
            raise ProviderError("response hit max_tokens before finishing")
        text = "".join(b.text for b in response.content if b.type == "text")
        brief = parse_json_text(text)
        if brief is None:
            raise ProviderError("Claude did not return parseable JSON")
        return brief


def make_provider(name: str, model: str | None, dry_run: bool = False):
    if name == "template":
        return None
    if name == "local":
        return LocalProvider(model, dry_run)
    if name == "claude":
        return ClaudeProvider(model, dry_run)
    raise ValueError(name)
