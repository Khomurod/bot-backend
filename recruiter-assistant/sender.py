"""The ONLY file that writes to Telegram (stage 3, "Ask me first").

It sends exactly what the owner approved, nothing else: plain text messages
(also as a reply to one message), forwards, an album of photos or files that
are already in Telegram (sent by reference: nothing is downloaded), "mark as
unread" afterwards so the owner still sees the chat as new in the Telegram
app, an album of photos the owner gave it himself (read from memory, never
written to disk), a driver's phone added as one line to the owner's own HIRING card
(phones.py checks the card again first), and (11 December 2026) an edit or a
delete for everyone of a message the app itself sent, on the owner's ✅ under
its preview (the hub checked it against its own records of what the app sent;
here the message must still be the account's own and, for an edit, still say
what the preview showed). It cannot pin or read-acknowledge anything, and edits
or deletes nothing else; test_read_only.py allows these six calls in this file
and nowhere else, and edits and deletes only in these three functions.

Pacing: a person types; a few seconds pass between messages, so a burst of
three does not arrive at once (and Telegram's flood limits stay far away).
"""
import asyncio
import io
import random

import phones


class SendError(Exception):
    pass


class Sender:
    def __init__(self, client, *, pause=(1.5, 3.5), sleep=asyncio.sleep, unparse=None):
        self.client = client
        self.pause = pause
        self.sleep = sleep
        # Telethon's text + entities -> HTML; handed in by the tests.
        self.unparse = unparse

    async def _breathe(self):
        await self.sleep(random.uniform(*self.pause))

    async def _mark_unread(self, peer):
        try:
            # Imported here so the tests can drive this class without Telethon installed.
            from telethon.tl.functions.messages import MarkDialogUnreadRequest

            entity = await self.client.get_input_entity(peer)
            await self.client(MarkDialogUnreadRequest(peer=entity, unread=True))
        except Exception:  # noqa: BLE001 - the messages went out; an unread mark is a courtesy
            pass

    async def reply(self, chat_id, messages, reply_to=None):
        """Send `messages` into the chat, in order (the first one as a reply when asked). @returns the sent ids."""
        sent = []
        for i, text in enumerate(messages):
            if i:
                await self._breathe()
            message = await self.client.send_message(chat_id, text, reply_to=None if i else reply_to)
            sent.append(message.id)
        await self._mark_unread(chat_id)
        return sent

    async def forward(self, to, from_chat, message_ids):
        """Forward messages (an album stays an album) from a chat it reads to an allowed chat."""
        forwarded = await self.client.forward_messages(to, [int(i) for i in message_ids], from_peer=from_chat)
        await self._mark_unread(to)
        items = forwarded if isinstance(forwarded, list) else [forwarded]
        return [getattr(m, "id", None) for m in items if m is not None]

    async def album(self, to, from_chat, message_ids, caption_html=None, reply_to=None):
        """Send pictures that are already in Telegram as one album: photos by reference (no download), an
        image sent as a file as a photo (read into memory only; 9 December 2026: HIRING posts are photos,
        never files).

        The caption (Telegram HTML, built by hiring.py) goes on the first item.
        @returns the sent message ids.
        """
        found = await self.client.get_messages(from_chat, ids=[int(i) for i in message_ids])
        if any(m is None or not getattr(m, "media", None) for m in found):
            raise SendError("a photo or file is gone from the chat")
        files = []
        for m in found:
            if (getattr(m, "document", None) or getattr(m, "web_preview", None)) and not getattr(m, "photo", None):
                # an image sent as a file, or the picture in a link's preview: uploaded as a photo
                data = await self.client.download_media(m, file=bytes)
                if not data:
                    raise SendError("a picture sent as a file could not be read")
                picture = io.BytesIO(data)
                picture.name = getattr(getattr(m, "file", None), "name", None) or "photo.jpg"
                files.append(picture)
            else:
                files.append(m.media)
        captions = [caption_html or ""] + [""] * (len(found) - 1)
        extra = {"reply_to": int(reply_to)} if reply_to else {}
        sent = await self.client.send_file(to, files, caption=captions, parse_mode="html", **extra)
        await self._mark_unread(to)
        items = sent if isinstance(sent, list) else [sent]
        return [getattr(m, "id", None) for m in items if m is not None]

    async def album_files(self, to, files, caption_html=None):
        """Photos the owner gave the assistant himself (11 December 2026), as one album: (bytes, mime) read
        from memory, never written to disk. The caption (Telegram HTML, built by hiring.py) on the first one.
        @returns the sent message ids."""
        pictures = []
        for i, (data, mime) in enumerate(files):
            picture = io.BytesIO(data)
            picture.name = f"photo{i + 1}.{'png' if mime == 'image/png' else 'jpg'}"
            pictures.append(picture)
        captions = [caption_html or ""] + [""] * (len(pictures) - 1)
        sent = await self.client.send_file(to, pictures, caption=captions, parse_mode="html")
        await self._mark_unread(to)
        items = sent if isinstance(sent, list) else [sent]
        return [getattr(m, "id", None) for m in items if m is not None]

    async def add_phone(self, chat_id, message_id, phone):
        """Add the driver's phone to the owner's own HIRING card, as one line after the name.

        The card is read again first; anything unexpected (not the owner's, not a
        card, a phone already there, changed) edits nothing (phones.with_phone_html).
        """
        unparse = self.unparse
        if unparse is None:
            # Imported here so the tests can drive this class without Telethon installed.
            from telethon.extensions import html as tg_html

            unparse = tg_html.unparse
        found = await self.client.get_messages(chat_id, ids=int(message_id))
        if found is None or not getattr(found, "out", False):
            raise SendError("the HIRING card is gone or is not yours")
        plain = found.message or ""
        new_html = phones.with_phone_html(plain, unparse(plain, found.entities or []), phone)
        if new_html is None:
            raise SendError("the card changed or already has a phone, so it was not edited")
        await self.client.edit_message(chat_id, int(message_id), new_html, parse_mode="html")
        return [int(message_id)]

    async def edit_sent(self, chat_id, message_id, text, old_text):
        """Edit a message the app sent: only the account's own, and only while it still says what the preview showed."""
        found = await self.client.get_messages(chat_id, ids=int(message_id))
        if found is None or not getattr(found, "out", False):
            raise SendError("the message is gone or is not yours")
        if " ".join(str(found.message or "").split()) != " ".join(str(old_text or "").split()):
            raise SendError("the message changed since the preview, so it was not edited")
        await self.client.edit_message(chat_id, int(message_id), text)
        return [int(message_id)]

    async def delete_sent(self, chat_id, message_ids):
        """Delete for everyone messages the app sent: only the account's own, all of them or none."""
        ids = [int(i) for i in message_ids]
        found = await self.client.get_messages(chat_id, ids=ids)
        if not ids or any(m is None or not getattr(m, "out", False) for m in found):
            raise SendError("a message is gone or is not yours, so nothing was deleted")
        await self.client.delete_messages(chat_id, ids, revoke=True)
        return []

    async def opener(self, group_id, post_id, messages):
        """Write to a post's author: the first message, the forwarded post, then the rest."""
        found = await self.client.get_messages(group_id, ids=int(post_id))
        if not found or not getattr(found, "sender_id", None):
            raise SendError("the post or its author is gone")
        author = await found.get_input_sender()
        if author is None:
            raise SendError("the post's author cannot be written to")
        first, rest = messages[0], messages[1:]
        sent = [(await self.client.send_message(author, first)).id]
        await self._breathe()
        forwarded = await self.client.forward_messages(author, int(post_id), from_peer=group_id)
        sent.append(getattr(forwarded, "id", None))
        for text in rest:
            await self._breathe()
            sent.append((await self.client.send_message(author, text)).id)
        await self._mark_unread(author)
        return sent
