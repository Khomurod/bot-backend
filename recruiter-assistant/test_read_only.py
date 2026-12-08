"""Stage 1 is READ ONLY: no file in this folder may call anything that writes
to Telegram (docs/architecture/recruiter-assistant.md → Stages).

This is a scan of the source, on purpose: it fails the moment a sending call
is added, whichever file it lands in, before anyone has to think about it.
The stage that builds sending changes this test together with the mode that
allows it.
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


class ReadOnlyTest(unittest.TestCase):
    def test_no_file_can_write_to_telegram(self):
        offenders = []
        for path in sorted(HERE.glob("*.py")):
            if path.name == "test_read_only.py":
                continue
            for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                if FORBIDDEN.search(line):
                    offenders.append(f"{path.name}:{number}: {line.strip()}")
        self.assertEqual(offenders, [], "stage 1 must not write to Telegram")

    def test_the_scan_itself_catches_a_send(self):
        self.assertTrue(FORBIDDEN.search("await client.send_message(chat, 'hi')"))
        self.assertTrue(FORBIDDEN.search("client(ForwardMessagesRequest(...))"))


if __name__ == "__main__":
    unittest.main()
