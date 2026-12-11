"""Only sender.py may write to Telegram, and only what "Ask me first" needs
(docs/architecture/recruiter-assistant.md → Stage 3).

This is a scan of the source, on purpose: it fails the moment a writing call
is added anywhere else, or a new kind of write (edit, delete, pin, read
acknowledgement, log-out) is added even to sender.py. Edits and deletes are
allowed only in the sender functions named below.
"""
import ast
import pathlib
import re
import unittest

HERE = pathlib.Path(__file__).resolve().parent

FORBIDDEN = re.compile(
    r"\b(?:send_message|send_file|send_read_acknowledge|forward_messages|edit_message|delete_messages"
    r"|pin_message|unpin_message|kick_participant|edit_permissions|edit_admin|delete_dialog|log_out"
    r"|SendMessageRequest|SendMediaRequest|SendMultiMediaRequest|ForwardMessagesRequest|EditMessageRequest"
    r"|DeleteMessagesRequest|ReadHistoryRequest|ReadMentionsRequest|MarkDialogUnreadRequest|UpdatePinnedMessageRequest)\b"
)


# The writes "Ask me first" and the owner's HIRING command need, allowed in sender.py and nowhere else:
# send a message, forward, send an album of media already in Telegram, mark unread, an edit of the
# owner's own HIRING card (a driver's phone, checked by phones.with_phone_html), and (11 December 2026)
# an edit or a delete for everyone of a message the app itself sent, on the owner's ✅ under its preview.
SENDER_ALLOWED = {"send_message", "forward_messages", "send_file", "MarkDialogUnreadRequest", "edit_message",
                  "delete_messages"}
# Where an edit or a delete may happen: these sender functions only, each reading the message again first.
EDITS_IN = {"edit_message": {"add_phone", "edit_sent"}, "delete_messages": {"delete_sent"}}
# Who may call the edit and the delete: the outbox's one branch for the owner's approved fix.
FIX_CALLS_IN = {"_fix_sent"}
USES_SENDER = re.compile(r"\bfrom sender import\b|\bimport sender\b|\bSender\(|"
                         r"\.(?:reply|opener|album|album_files|add_phone|edit_sent|delete_sent)\(")


class ReadOnlyTest(unittest.TestCase):
    def test_only_sender_writes_and_only_the_allowed_calls(self):
        offenders = []
        for path in sorted(HERE.glob("*.py")):
            if path.name.startswith("test_"):
                continue
            for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                for m in FORBIDDEN.finditer(line):
                    name = m.group(0)
                    if path.name == "sender.py" and name in SENDER_ALLOWED:
                        continue
                    offenders.append(f"{path.name}:{number}: {name}")
        self.assertEqual(offenders, [], "only sender.py writes, and only the allowed calls")

    def test_the_sender_is_called_only_by_the_outbox(self):
        callers = []
        for path in sorted(HERE.glob("*.py")):
            if path.name.startswith("test_") or path.name in ("sender.py", "outbox.py", "main.py"):
                continue
            if USES_SENDER.search(path.read_text(encoding="utf-8")):
                callers.append(path.name)
        self.assertEqual(callers, [], "the pipeline decides; only the outbox sends what the owner approved")

    def test_edits_and_deletes_only_in_their_sender_functions_called_by_the_outbox_fix(self):
        """The two wider writes stay where they are checked: sender.add_phone / edit_sent / delete_sent,
        called (for edit_sent and delete_sent) only from the outbox's branch for an approved fix, which the
        hub records only for messages its own records say the app sent (services/recruiterAssistant/events.js)."""
        def calls(path):
            tree = ast.parse(path.read_text(encoding="utf-8"))
            for fn in ast.walk(tree):
                if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    for node in ast.walk(fn):
                        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                            yield fn.name, node.func.attr
        wrong = [f"sender.py:{fn}: {name}" for fn, name in calls(HERE / "sender.py")
                 if name in EDITS_IN and fn not in EDITS_IN[name]]
        wrong += [f"outbox.py:{fn}: {name}" for fn, name in calls(HERE / "outbox.py")
                  if name in ("edit_sent", "delete_sent") and fn not in FIX_CALLS_IN]
        self.assertEqual(wrong, [])
        self.assertIn(("delete_sent", "delete_messages"), set(calls(HERE / "sender.py")))

    def test_the_scan_itself_catches_a_send(self):
        self.assertTrue(FORBIDDEN.search("await client.send_message(chat, 'hi')"))
        self.assertTrue(FORBIDDEN.search("client(ForwardMessagesRequest(...))"))


if __name__ == "__main__":
    unittest.main()
