'use strict';

/**
 * Recruiter Assistant: photos the owner gives the assistant himself, to post a driver to HIRING
 * (11 December 2026: CDLs and medical cards also come by email or Facebook). They come as photos
 * sent to the Wenze bot in the owner's private chat, or files picked in "Talk to the assistant" on
 * the settings page. docs/architecture/recruiter-assistant-talk.md → Photos to HIRING.
 *
 * IN MEMORY ONLY (docs/architecture/hiring-cdl-reading.md): the pictures are never written to the
 * database, a file or a log. An upload lives here until it is posted, skipped or expired, and at
 * most TTL_MINUTES; a restart forgets it (the owner sends the photos again). A photo sent to the
 * bot is kept as its Telegram file id and read from Telegram only when the worker asks for it.
 *
 * An upload belongs to the owner's message it came with. When the assistant asks who the driver is
 * from, the owner's next message (within ASK_MINUTES) belongs to it too, so "from April" carries on.
 */

const crypto = require('crypto');

const TTL_MINUTES = 120;
const ASK_MINUTES = 60;
const MAX_FILES = 6;
const MAX_BYTES = 10 * 1024 * 1024;
// JPEG and PNG only: a WebP may arrive in Telegram as a sticker, not a photo.
const IMAGES = ['image/jpeg', 'image/png'];
const ID = /^[a-f0-9]{32}$/;

const store = new Map();
const byMessage = new Map();

class UploadError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

function sweep(now = Date.now()) {
  for (const [id, u] of store) {
    if (now - u.createdAt > TTL_MINUTES * 60000) drop(id);
  }
}

/** @param files [{mime, data: Buffer}] or [{fileId}] (a photo sent to the bot). @returns the upload id */
function create(files, now = Date.now()) {
  sweep(now);
  const list = Array.isArray(files) ? files : [];
  if (!list.length) throw new UploadError('no photo');
  if (list.length > MAX_FILES) throw new UploadError(`at most ${MAX_FILES} photos`);
  const clean = list.map((f) => {
    if (f && typeof f.fileId === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(f.fileId)) {
      return { fileId: f.fileId, mime: IMAGES.includes(f.mime) ? f.mime : 'image/jpeg' };
    }
    if (!f || !Buffer.isBuffer(f.data) || !IMAGES.includes(f.mime)) throw new UploadError('only JPG or PNG photos');
    if (!f.data.length || f.data.length > MAX_BYTES) throw new UploadError('a photo is empty or over 10 MB');
    return { mime: f.mime, data: f.data };
  });
  const id = crypto.randomBytes(16).toString('hex');
  store.set(id, { createdAt: now, files: clean, asking: null, messages: new Set() });
  return id;
}

/** The owner's message `messageId` came with upload `id`, or (when the assistant is asking) answers it. */
function link(messageId, id, now = Date.now()) {
  sweep(now);
  let target = id && store.has(id) ? id : null;
  if (!target) {
    for (const [uid, u] of store) {
      if (u.asking && now - u.asking <= ASK_MINUTES * 60000) target = uid;
    }
  }
  if (!target) return null;
  store.get(target).messages.add(String(messageId));
  byMessage.set(String(messageId), target);
  return target;
}

/** What the worker is told about an owner's message: {id, count} or null. Never the pictures. */
function forMessage(messageId) {
  const id = byMessage.get(String(messageId));
  const u = id ? store.get(id) : null;
  return u ? { id, count: u.files.length } : null;
}

/** The assistant asked who the driver is from: the owner's next message belongs to this upload. */
function asking(id, now = Date.now()) {
  const u = store.get(String(id));
  if (!u) return false;
  u.asking = now;
  return true;
}

/** The preview is shown: later messages no longer belong to this upload. */
function settle(id) {
  const u = store.get(String(id));
  if (u) u.asking = null;
  return Boolean(u);
}

/**
 * One picture, for the worker (reading or posting) or the preview: {mime, data: Buffer}, or null when
 * the upload is gone. A bot photo is read from Telegram here, into memory only (its link holds the
 * bot token: never logged).
 */
async function file(id, n, { telegram = null, fetchImpl = globalThis.fetch } = {}) {
  sweep();
  const u = store.get(String(id));
  const f = u?.files[Number(n)];
  if (!f) return null;
  if (f.data) return { mime: f.mime, data: f.data };
  if (!telegram) return null;
  const url = await telegram.getFileLink(f.fileId);
  const res = await fetchImpl(String(url));
  if (!res.ok) throw new Error(`Telegram file ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_BYTES) throw new UploadError('a photo is over 10 MB');
  f.data = data;
  return { mime: f.mime, data };
}

/** Forget an upload: posted, skipped, expired, refused or a duplicate. */
function drop(id) {
  const u = store.get(String(id));
  if (!u) return false;
  for (const m of u.messages) byMessage.delete(m);
  for (const f of u.files) f.data = null;
  store.delete(String(id));
  return true;
}

/** A HIRING post built from an upload is done with (sent, skipped, expired or failed): its pictures go. */
function dropFor(event) {
  const id = event?.draft?.hiring?.upload?.id;
  return id ? drop(id) : false;
}

function size() {
  return store.size;
}

module.exports = {
  IMAGES, ID, MAX_FILES, MAX_BYTES, TTL_MINUTES, ASK_MINUTES, UploadError, create, link, forMessage, asking, settle, file, drop, dropFor, size,
};
