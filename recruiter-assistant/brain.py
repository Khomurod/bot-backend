"""One question to Claude, one structured answer, and what it cost.

The only file that imports the Anthropic SDK. It asks; it decides nothing:
decisions.py turns the answer into an action and guards.py checks it. The
model is the owner's choice from the settings (Sonnet by default).

- Structured output (`output_config.format`): the API itself holds the answer
  to the JSON shape in decisions.py.
- Effort: "medium" for a conversation, "low" for picking posts from a batch.
- A refusal, a cut-off answer or an API failure is returned as text that is
  not JSON, which decisions.py turns into `ask_owner` (the owner answers).
- Usage is returned with every answer so pricing.py can count the day's spend.
- `plan_step` is one turn of the owner's Telegram command (tasks.py): the model
  may call the tools it is given (reading tools, or one final proposal);
  tasks.py runs the loop and decides what each call may do.
"""
import anthropic

from commands import COMMAND_SCHEMA
from decisions import CHAT_SCHEMA, SCAN_SCHEMA

MAX_TOKENS = 4000


def _usage(response):
    u = getattr(response, "usage", None)
    return {
        "input_tokens": int(getattr(u, "input_tokens", 0) or 0),
        "output_tokens": int(getattr(u, "output_tokens", 0) or 0),
        "cache_read_tokens": int(getattr(u, "cache_read_input_tokens", 0) or 0),
        "cache_write_tokens": int(getattr(u, "cache_creation_input_tokens", 0) or 0),
    }


def _text(response):
    if getattr(response, "stop_reason", None) == "refusal":
        return "", "the model declined to answer"
    if getattr(response, "stop_reason", None) == "max_tokens":
        return "", "the model's answer was cut off"
    for block in getattr(response, "content", None) or []:
        if getattr(block, "type", None) == "text":
            return block.text, None
    return "", "the model gave no answer"


class Brain:
    def __init__(self, api_key, timeout=60.0):
        self.client = anthropic.AsyncAnthropic(api_key=api_key, timeout=timeout, max_retries=2)
        self.fatal = None

    async def _ask(self, model, system, user_text, schema, effort):
        try:
            response = await self.client.messages.create(
                model=model,
                max_tokens=MAX_TOKENS,
                system=system,
                messages=[{"role": "user", "content": user_text}],
                output_config={"effort": effort, "format": {"type": "json_schema", "schema": schema}},
            )
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError):
            # No later call can work with this key: main.py stops the worker and tells the owner.
            self.fatal = "The Anthropic API key was refused. Enter a working key on the settings page."
            return {"text": "", "problem": "the Anthropic key was refused", "usage": {}, "model": model}
        except (anthropic.NotFoundError, anthropic.BadRequestError) as err:
            # Our request is wrong (a model that does not exist, a field it does not take):
            # retrying cannot help, so the worker stops and the owner is told.
            self.fatal = f"Claude refused the request for model {model} ({err.status_code}). Choose another model on the settings page."
            return {"text": "", "problem": "the request was refused", "usage": {}, "model": model}
        except anthropic.APIError as err:
            status = getattr(err, "status_code", None)
            return {"text": "", "problem": f"the model could not be reached ({status or type(err).__name__})",
                    "usage": {}, "model": model}
        text, problem = _text(response)
        return {"text": text, "problem": problem, "usage": _usage(response), "model": model}

    async def plan_step(self, model, system, messages, tools):
        """One turn of a tool-using conversation. Tool choice stays "auto" (forcing one is refused by
        the newest models); the system prompt names the tools to end with."""
        try:
            response = await self.client.messages.create(
                model=model, max_tokens=MAX_TOKENS, system=system, messages=messages, tools=tools,
                output_config={"effort": "high"},
            )
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError):
            self.fatal = "The Anthropic API key was refused. Enter a working key on the settings page."
            return {"content": [], "calls": [], "problem": "the Anthropic key was refused", "usage": {}, "model": model}
        except (anthropic.NotFoundError, anthropic.BadRequestError) as err:
            return {"content": [], "calls": [], "problem": f"the request was refused ({err.status_code})", "usage": {}, "model": model}
        except anthropic.APIError as err:
            status = getattr(err, "status_code", None)
            return {"content": [], "calls": [], "problem": f"the model could not be reached ({status or type(err).__name__})",
                    "usage": {}, "model": model}
        problem = None
        if response.stop_reason == "refusal":
            problem = "the model declined to answer"
        elif response.stop_reason == "max_tokens":
            problem = "the model's answer was cut off"
        calls = [(b.id, b.name, b.input) for b in response.content if getattr(b, "type", None) == "tool_use"]
        # The content goes back unchanged on the next turn (thinking blocks included).
        return {"content": response.content, "calls": calls, "problem": problem, "usage": _usage(response), "model": model}

    async def decide_chat(self, model, system, user_text):
        return await self._ask(model, system, user_text, CHAT_SCHEMA, "medium")

    async def pick_posts(self, model, system, user_text):
        return await self._ask(model, system, user_text, SCAN_SCHEMA, "low")

    async def review(self, model, system, user_text, schema):
        """The pre-send check (presend.py). A failure is returned as a problem and never stops the worker
        (unlike a refused decision): the draft it was checking is then held for the owner."""
        try:
            response = await self.client.messages.create(
                model=model, max_tokens=1000, system=system, messages=[{"role": "user", "content": user_text}],
                output_config={"effort": "low", "format": {"type": "json_schema", "schema": schema}},
            )
        except anthropic.APIError as err:
            return {"text": "", "problem": f"the check could not run ({getattr(err, 'status_code', None) or type(err).__name__})",
                    "usage": {}, "model": model}
        text, problem = _text(response)
        return {"text": text, "problem": problem, "usage": _usage(response), "model": model}

    async def structured(self, model, system, user_text, schema, effort="low"):
        """A small JSON answer of the given shape (the Safety relay's ask, the weekly digest)."""
        return await self._ask(model, system, user_text, schema, effort)

    async def command(self, model, system, user_text):
        """The owner's own words (commands.py)."""
        return await self._ask(model, system, user_text, COMMAND_SCHEMA, "medium")
