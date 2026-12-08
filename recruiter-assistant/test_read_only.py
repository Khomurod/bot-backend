"""Only sender.py may write to Telegram, and only what "Ask me first" needs
(docs/architecture/recruiter-assistant.md → Stage 3).

This is a scan of the source, on purpose: it fails the moment a writing call
is added anywhere else, or a new kind of write (edit, delete, pin, read
acknowledgement, log-out) is added even to sender.py.
"""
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
# send a message, forward, send an album of media already in Telegram, mark unread, and one edit
# (a driver's phone added to the owner's own HIRING card, checked by phones.with_phone_html).
SENDER_ALLOWED = {"send_message", "forward_messages", "send_file", "MarkDialogUnreadRequest", "edit_message"}
USES_SENDER = re.compile(r"\bfrom sender import\b|\bimport sender\b|\bSender\(|\.(?:reply|opener|album|add_phone)\(")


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
        self.assertEqual(offenders, [], "only sender.py writes, and only send / forward / mark unread")

    def test_the_sender_is_called_only_by_the_outbox(self):
        callers = []
        for path in sorted(HERE.glob("*.py")):
            if path.name.startswith("test_") or path.name in ("sender.py", "outbox.py", "main.py"):
                continue
            if USES_SENDER.search(path.read_text(encoding="utf-8")):
                callers.append(path.name)
        self.assertEqual(callers, [], "the pipeline decides; only the outbox sends what the owner approved")

    def test_the_scan_itself_catches_a_send(self):
        self.assertTrue(FORBIDDEN.search("await client.send_message(chat, 'hi')"))
        self.assertTrue(FORBIDDEN.search("client(ForwardMessagesRequest(...))"))


if __name__ == "__main__":
    unittest.main()
