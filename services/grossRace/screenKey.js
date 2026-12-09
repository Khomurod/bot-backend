/**
 * The race screens' secret link (`/dispatch?screen=KEY`): the only way a
 * PUBLIC board gets Samsara safety events — a driver's video, name and
 * position. docs/architecture/gross-race-safety-events.md.
 *
 * - The key is 24 random bytes, base64url. Requests are checked against its
 *   sha256 (`screen_key_hash`), compared in constant time.
 * - It is ALSO kept encrypted, only under INTEGRATION_SECRET_KEY (never the
 *   DATABASE_URL fallback, the rule of app-secrets.md), so Settings → Gross
 *   Grand Prix can show the link again to a full administrator. Without that
 *   key no link can be made, and the page says so.
 * - A clip's address carries a token for that one clip, valid two hours and
 *   signed with a secret this process made at start, never the key itself: a
 *   <video> cannot send a header, and the key must not sit in every request
 *   line a proxy may log. The example page (a signed-in administrator, maybe
 *   no link at all) gets the same kind of token. A restart makes every token
 *   void; a screen asks again within 30 seconds.
 */
const crypto = require('crypto');
const sharedCrypto = require('../../lib/security/sharedIntegrationCrypto');

const KEY = /^[A-Za-z0-9_-]{20,64}$/;
const TOKEN = /^(\d{10})\.([a-f0-9]{32})$/;
const CLIP_TOKEN_MS = 2 * 60 * 60 * 1000;
const PROCESS_SECRET = crypto.randomBytes(32);

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

/** The environment holding ONLY the explicit key, so the fallback can never be used. */
function explicitKeyEnv(env = process.env) {
  const key = String(env.INTEGRATION_SECRET_KEY || '').trim();
  return key ? { INTEGRATION_SECRET_KEY: key } : null;
}

/** Whether a link can be made here (INTEGRATION_SECRET_KEY is set). */
function canStoreKey(env = process.env) {
  return Boolean(explicitKeyEnv(env));
}

/**
 * A new key, its hash and its encrypted copy.
 * @throws {Error} code NO_KEY_MATERIAL without INTEGRATION_SECRET_KEY
 */
function newScreenKey(env = process.env) {
  const keyEnv = explicitKeyEnv(env);
  if (!keyEnv) {
    const err = new Error('INTEGRATION_SECRET_KEY is not set');
    err.code = 'NO_KEY_MATERIAL';
    throw err;
  }
  const key = crypto.randomBytes(24).toString('base64url');
  return {
    key,
    hash: sha256(key),
    encrypted: sharedCrypto.encryptShared(key, keyEnv),
    fingerprint: sharedCrypto.fingerprint(keyEnv),
  };
}

/** The stored key in clear for a full administrator, or null when it cannot be opened here. */
function openScreenKey(settings, env = process.env) {
  const keyEnv = explicitKeyEnv(env);
  if (!keyEnv || !settings || !settings.screenKeyEncrypted) return null;
  if (settings.screenKeyFingerprint && settings.screenKeyFingerprint !== sharedCrypto.fingerprint(keyEnv)) return null;
  const key = sharedCrypto.safeDecryptShared(settings.screenKeyEncrypted, keyEnv);
  return key && sha256(key) === settings.screenKeyHash ? key : null;
}

function sameHex(a, b) {
  const left = Buffer.from(String(a || ''), 'hex');
  const right = Buffer.from(String(b || ''), 'hex');
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** Whether `key` (from a screen) is the current link's key. */
function keyMatches(key, settings) {
  if (typeof key !== 'string' || !KEY.test(key) || !settings || !settings.screenKeyHash) return false;
  return sameHex(sha256(key), settings.screenKeyHash);
}

function sign(eventKey, expires, secret) {
  return crypto.createHmac('sha256', secret).update(`clip:${eventKey}:${expires}`).digest('hex').slice(0, 32);
}

/** The token on one clip's address: `<expiry in seconds>.<signature>`, valid two hours. */
function clipToken(eventKey, { now = Date.now(), secret = PROCESS_SECRET } = {}) {
  const expires = Math.floor((now + CLIP_TOKEN_MS) / 1000);
  return `${expires}.${sign(eventKey, expires, secret)}`;
}

function clipTokenMatches(token, eventKey, { now = Date.now(), secret = PROCESS_SECRET } = {}) {
  const match = typeof token === 'string' ? TOKEN.exec(token) : null;
  if (!match || Number(match[1]) * 1000 <= now) return false;
  return sameHex(match[2], sign(eventKey, match[1], secret));
}

module.exports = {
  sha256, canStoreKey, newScreenKey, openScreenKey, keyMatches, clipToken, clipTokenMatches,
};
