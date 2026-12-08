"""What one model call cost, in dollars, from the usage Anthropic reports.

Pure. Prices are Anthropic's first-party list prices per million tokens as of
November 2026 (input, output, cache read, 5-minute cache write = 1.25 x input).
A model missing from the table is priced at the most expensive known rate, so
an unknown model can only OVERSTATE spend and stop the day early, never let it
run past the owner's limit.
"""

PRICES_PER_MILLION = {
    "claude-sonnet-5-5": (2.00, 10.00, 0.10, 2.50),
    "claude-opus-5-5": (4.00, 20.00, 0.20, 5.00),
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125),
}
PRICED_AT = "2026-11"

_MOST_EXPENSIVE = max(PRICES_PER_MILLION.values(), key=lambda p: p[1])


def prices_for(model):
    return PRICES_PER_MILLION.get(str(model or ""), _MOST_EXPENSIVE)


def cost_usd(model, usage):
    """`usage`: dict with input_tokens, output_tokens, cache_read_tokens, cache_write_tokens.

    Anthropic's `input_tokens` already excludes the cached part, so the four
    counts are added, never overlapped.
    """
    usage = usage or {}
    p_in, p_out, p_read, p_write = prices_for(model)
    total = (
        int(usage.get("input_tokens") or 0) * p_in
        + int(usage.get("output_tokens") or 0) * p_out
        + int(usage.get("cache_read_tokens") or 0) * p_read
        + int(usage.get("cache_write_tokens") or 0) * p_write
    ) / 1_000_000
    return round(total, 5)


def budget_left(spent_today, daily_budget):
    """Dollars left today; never negative."""
    try:
        return max(0.0, float(daily_budget) - float(spent_today))
    except (TypeError, ValueError):
        return 0.0
