"""One decision from Claude: the owner's model, or the cascade, and the trial beside it.

No Anthropic SDK here (brain.py asks) and no Telegram: pipeline.py hands in
how to turn an answer into a decision, so the code guards run on every
model's answer exactly as before. Which model, and when to go up a tier, is
cascade.py. Every call is charged to the day's spend as it happens, so the
daily limit holds across tiers.
"""
import cascade
import pricing
import prompts


class Asker:
    def __init__(self, brain, settings_of, charge, budget_ok):
        self.brain = brain
        self.settings_of = settings_of
        self.charge = charge
        self.budget_ok = budget_ok

    def _model(self):
        return self.settings_of().get("model")

    def _bar(self):
        try:
            return int(self.settings_of().get("autoMinConfidence") or 85)
        except (TypeError, ValueError):
            return 85

    def _trial_wanted(self):
        model = self._model()
        return bool(self.settings_of().get("cascadeTrial")) and model not in (cascade.CASCADE, cascade.HAIKU)

    async def _call(self, job, model, user_text):
        system = prompts.system_blocks(self.settings_of(), job)
        ask = self.brain.decide_chat if job == "chat" else self.brain.pick_posts
        answer = await ask(model, system, user_text)
        cost = pricing.cost_usd(model, answer.get("usage"))
        self.charge(cost)
        return answer, cost

    async def chat(self, user_text, new_texts, finalize):
        """@returns (answer, decision, cost, extra); decision None = the model was not reached (try later)."""
        bar = self._bar()

        def settle(model, answer, cost):
            decision = finalize(answer)
            return decision, cascade.chat_stands(decision, model, bar), cascade.chat_tier(model, decision, cost)

        models = cascade.chat_models(self._model(), new_texts)
        answer, decision, cost, tiers = await cascade.run(
            models, lambda m: self._call("chat", m, user_text), settle, self.budget_ok)
        extra = {"tiers": tiers} if self._model() == cascade.CASCADE else {}
        if decision is not None and self._trial_wanted() and self.budget_ok():
            trial, trial_cost = await self._trial_chat(user_text, finalize, decision, bar)
            if trial:
                extra["trial"] = trial
                cost += trial_cost
        return answer, decision, cost, extra

    async def _trial_chat(self, user_text, finalize, decision, bar):
        """Haiku on the same input, recorded only: would it have decided alone, and the same way?"""
        answer, cost = await self._call("chat", cascade.HAIKU, user_text)
        if answer.get("problem") and not answer.get("usage"):
            return None, cost
        cheap = finalize(answer)
        stands = cascade.chat_stands(cheap, cascade.HAIKU, bar)
        return {**cascade.chat_tier(cascade.HAIKU, cheap, cost), "stands": stands,
                "agrees": cheap.get("action") == decision.get("action")}, cost

    async def scan(self, user_text, finalize):
        """finalize(answer) -> (matches, problem). @returns (answer, (matches, problem) or None, cost, extra)."""
        bar = self._bar()

        def settle(model, answer, cost):
            matches, problem = finalize(answer)
            stands = problem is None and cascade.scan_stands(matches, bar)
            return (matches, problem), stands, cascade.scan_tier(model, matches, cost)

        models = cascade.scan_models(self._model())
        answer, result, cost, tiers = await cascade.run(
            models, lambda m: self._call("scan", m, user_text), settle, self.budget_ok)
        extra = {"tiers": tiers} if self._model() == cascade.CASCADE else {}
        if result is not None and self._trial_wanted() and self.budget_ok():
            cheap_answer, trial_cost = await self._call("scan", cascade.HAIKU, user_text)
            cost += trial_cost
            if cheap_answer.get("usage"):
                cheap, problem = finalize(cheap_answer)
                picked = {m["message_id"] for m in result[0]}
                extra["trial"] = {
                    **cascade.scan_tier(cascade.HAIKU, cheap, trial_cost),
                    "stands": problem is None and cascade.scan_stands(cheap, bar),
                    "agrees": {m["message_id"] for m in cheap} == picked,
                }
        return answer, result, cost, extra
