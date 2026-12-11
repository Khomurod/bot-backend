/**
 * Recruiter Assistant — admin API client (Settings → Recruiter Assistant).
 *
 * Every answer is the whole page's view: `{ settings, missing, models,
 * availableModes, worker, spentTodayUsd, recent }`. Credentials go one way
 * only: the server never sends a stored value back. The test message answers
 * `{ ok: false, message }` with HTTP 200 when Telegram refused it.
 */

import { API_BASE, getHeaders, handleApiError } from './http';

const BASE = `${API_BASE}/settings/recruiter-assistant`;
const JSON_HEADERS = () => ({ ...getHeaders(), 'Content-Type': 'application/json' });

async function call(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) { await handleApiError(res); }
  return res.json();
}

export function getRecruiterAssistant() {
  return call(BASE, { headers: getHeaders() });
}

/** Save. Omitted fields keep their stored value. */
export function updateRecruiterAssistant(payload) {
  return call(BASE, { method: 'PUT', headers: JSON_HEADERS(), body: JSON.stringify(payload) });
}

/** Store any of the four credentials; an empty field keeps the stored one. */
export function saveRecruiterAssistantCredentials(payload) {
  return call(`${BASE}/credentials`, { method: 'PUT', headers: JSON_HEADERS(), body: JSON.stringify(payload) });
}

export function clearRecruiterAssistantCredentials() {
  return call(`${BASE}/credentials`, { method: 'DELETE', headers: getHeaders() });
}

/** Message the saved owner through the Wenze bot, to prove it can reach them. */
export function sendRecruiterAssistantTestMessage() {
  return call(`${BASE}/test-message`, { method: 'POST', headers: getHeaders() });
}

/** Read the owner's Telegram folders again (the list on card 4). */
export function refreshRecruiterAssistantTelegram() {
  return call(`${BASE}/refresh-telegram`, { method: 'POST', headers: getHeaders() });
}

/** The conversation with the assistant: `{ messages, running }`. */
export function getRecruiterAssistantChat() {
  return call(`${BASE}/chat`, { headers: getHeaders() });
}

export function sendRecruiterAssistantChat(text) {
  return call(`${BASE}/chat`, { method: 'POST', headers: JSON_HEADERS(), body: JSON.stringify({ text }) });
}

/**
 * Photos of a driver's CDL and medical card, with a few words ("send to hiring, from April"), to post
 * the driver to HIRING. Kept in the server's memory only. No Content-Type header: the browser sets it,
 * with the boundary, for FormData.
 */
export function sendRecruiterAssistantPhotos(text, files) {
  const form = new FormData();
  form.append('text', text || '');
  for (const f of files || []) form.append('photos', f);
  return call(`${BASE}/chat/photos`, { method: 'POST', headers: getHeaders(), body: form });
}

/** ✅ / ✖ on a change the assistant proposed. */
export function decideRecruiterAssistantProposal(id, approve) {
  return call(`${BASE}/chat/${id}/decide`, { method: 'POST', headers: JSON_HEADERS(), body: JSON.stringify({ approve }) });
}

/** Stop using one of the lessons taught with /learn (the same as /forget N). */
export function removeRecruiterAssistantLesson(id) {
  return call(`${BASE}/lessons/${id}`, { method: 'DELETE', headers: getHeaders() });
}

/** The owner's option on a question the assistant asked back (HIRING command). */
export function chooseRecruiterAssistantChoice(id, n) {
  return call(`${BASE}/chat/${id}/choose`, { method: 'POST', headers: JSON_HEADERS(), body: JSON.stringify({ n }) });
}
