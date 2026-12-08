"""The pure rules: schedule, pre-filter, guards, pricing. Made-up posts only.

Run: python -m unittest discover -s recruiter-assistant -p "test_*.py"
"""
import unittest
from datetime import datetime, timezone

import guards
import prefilter
import pricing
import schedule

DAILY = {d: {"from": "06:00", "to": "21:00"} for d in schedule.DAYS}


def utc(y, mo, d, h, mi=0):
    return datetime(y, mo, d, h, mi, tzinfo=timezone.utc)


class ScheduleTest(unittest.TestCase):
    def test_inside_and_outside_the_window_in_the_settings_zone(self):
        # 2026-12-08 is a Tuesday; Chicago is UTC-6 in December.
        self.assertTrue(schedule.is_open(utc(2026, 12, 8, 12), DAILY, "America/Chicago"))   # 06:00 local
        self.assertFalse(schedule.is_open(utc(2026, 12, 8, 11, 59), DAILY, "America/Chicago"))  # 05:59
        self.assertTrue(schedule.is_open(utc(2026, 12, 9, 2, 59), DAILY, "America/Chicago"))  # 20:59
        self.assertFalse(schedule.is_open(utc(2026, 12, 9, 3), DAILY, "America/Chicago"))  # 21:00 closes

    def test_a_closed_day_and_bad_input_are_closed(self):
        closed_tuesday = {**DAILY, "tue": None}
        self.assertFalse(schedule.is_open(utc(2026, 12, 8, 15), closed_tuesday, "America/Chicago"))
        self.assertFalse(schedule.is_open(utc(2026, 12, 8, 15), None, "America/Chicago"))
        self.assertFalse(schedule.is_open(utc(2026, 12, 8, 15), {"tue": {"from": "x"}}, "America/Chicago"))

    def test_an_unreadable_zone_is_closed_not_utc(self):
        self.assertFalse(schedule.is_open(utc(2026, 12, 8, 15), DAILY, "Not/AZone"))
        self.assertEqual(schedule.local_date(utc(2026, 12, 9, 3), "Not/AZone"), "2026-12-09")

    def test_the_budget_day_is_the_local_day(self):
        self.assertEqual(schedule.local_date(utc(2026, 12, 9, 3), "America/Chicago"), "2026-12-08")


class PrefilterTest(unittest.TestCase):
    def drop(self, text, **limits):
        return prefilter.reasons_to_drop(text, **limits)

    def test_a_clean_offer_is_kept(self):
        self.assertEqual(self.drop("Company driver, 5 years exp, OTR, dry van, no SAP, asking 80 cpm"), [])

    def test_hard_rules_drop_with_a_reason(self):
        cases = {
            "Lease driver, 6 yrs exp": "lease or owner-operator",
            "Owner operator looking for a carrier": "lease or owner-operator",
            "CDL A, wants 32% of gross": "asks more than 30% of gross",
            "W2 legal driver, 5 years exp": "W2",
            "Driver with his wife as a passenger": "wants a passenger",
            "Comes with a small dog, 6 yrs exp": "wants a pet on the truck",
            "Wants $1800/week fixed": "asks fixed pay",
            "Driver in SAP step 3, 4 yrs experience": "SAP not completed",
            "Only Amazon relay loads": "Amazon loads",
            "Reefer only, 3 years exp": "wants another trailer type only",
            "Home daily please": "local or home daily",
            "Experience: 1.5 years, OTR": "less than 2 years of experience",
            "8 months of experience": "less than 2 years of experience",
            "Asking 0.92/mile, 4 yrs exp": "asks more than 85 CPM",
            "Age: 62, 20 years exp": "older than 60",
        }
        for text, reason in cases.items():
            with self.subTest(text=text):
                self.assertIn(reason, self.drop(text))

    def test_completed_sap_and_no_amazon_are_not_dropped(self):
        self.assertEqual(self.drop("SAP completed last year, 3 years exp"), [])
        self.assertEqual(self.drop("No SAP, no Amazon, no pets, no passengers, 4 years exp"), [])

    def test_a_percentage_up_to_the_limit_is_kept(self):
        self.assertEqual(self.drop("asking 28% of gross, 4 years exp"), [])
        self.assertIn("asks a percentage of gross", self.drop("asking 28% of gross", max_percent=0))

    def test_limits_come_from_the_settings(self):
        self.assertEqual(self.drop("asking 90 cpm", max_cpm=95), [])
        self.assertIn("asks more than 85 CPM", self.drop("asking 90 cpm"))
        self.assertEqual(self.drop("1 year experience", min_years=1), [])

    def test_unclear_numbers_are_kept_for_the_model(self):
        # A truck year, a phone number and miles are not pay or experience.
        self.assertEqual(self.drop("Drove a 2019 Cascadia, 120k miles, call 312 555 0100"), [])


class GuardsTest(unittest.TestCase):
    def test_short_plain_answers_pass(self):
        self.assertEqual(guards.problems(["Hello", "still available?"]), [])
        self.assertEqual(guards.problems(["checking"]), [])
        self.assertEqual(guards.problems(["Company driver: 80 CPM", "2+ yrs exp, no SAP"]), [])

    def test_money_is_never_named_by_default(self):
        for text in ("we can do $500", "500 dollars ok", "1.5k is fine", "usd 700"):
            with self.subTest(text=text):
                self.assertIn("names an amount of money", guards.problems([text]))

    def test_a_fee_up_to_the_owners_limit_passes_and_more_is_held(self):
        self.assertEqual(guards.problems(["$600 works bro, if qualified"], max_fee_usd=700), [])
        self.assertEqual(guards.problems(["700 dollars ok"], max_fee_usd=700), [])
        self.assertIn("names more than $700", guards.problems(["we can do $750"], max_fee_usd=700))
        self.assertIn("names more than $700", guards.problems(["1.5k is fine"], max_fee_usd=700))
        self.assertIn("names more than $700", guards.problems(["$2500 ($250 for 10 weeks)"], max_fee_usd=700))
        self.assertEqual(guards.problems(["10k miles a month"], max_fee_usd=0), [])

    def test_cpm_above_the_ceiling_is_held(self):
        self.assertIn("offers more than 85 CPM", guards.problems(["we can do 90 cpm"]))
        self.assertEqual(guards.problems(["we can do 90 cpm"], max_cpm=90), [])

    def test_secrets_links_and_size(self):
        self.assertIn("looks like a card or account number", guards.problems(["4111 1111 1111 1111"]))
        self.assertIn("mentions an SSN", guards.problems(["send his 123-45-6789"]))
        self.assertIn("mentions a password or code", guards.problems(["what is the login code"]))
        self.assertIn("contains a link", guards.problems(["see https://example.com"]))
        self.assertIn("a message longer than 300 characters", guards.problems(["x" * 301]))
        self.assertIn("more than 3 messages", guards.problems(["a", "b", "c", "d"]))
        self.assertEqual(guards.problems([]), ["no message to send"])


class PricingTest(unittest.TestCase):
    def test_cost_adds_the_four_counts(self):
        usage = {"input_tokens": 1_000_000, "output_tokens": 100_000, "cache_read_tokens": 1_000_000, "cache_write_tokens": 0}
        self.assertAlmostEqual(pricing.cost_usd("claude-sonnet-5-5", usage), 2.0 + 1.0 + 0.1)

    def test_an_unknown_model_is_priced_at_the_most_expensive(self):
        usage = {"output_tokens": 1_000_000}
        self.assertAlmostEqual(pricing.cost_usd("claude-new-model", usage), 20.0)

    def test_budget_left_never_negative(self):
        self.assertEqual(pricing.budget_left(6, 5), 0.0)
        self.assertAlmostEqual(pricing.budget_left(1.25, 5), 3.75)


if __name__ == "__main__":
    unittest.main()
