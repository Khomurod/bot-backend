/**
 * Facebook leads infrastructure — database façade.
 *
 * RE-EXPORT ONLY. `database/db.js` spreads this module and several services
 * import it directly, so the path stays the stable public seam while the
 * queries live in focused modules grouped by the table family they own:
 *
 *   ./facebookLeads/connectSessions.js  token-gated /connect OAuth sessions
 *   ./facebookLeads/pageConnections.js  connected Pages + encrypted tokens
 *   ./facebookLeads/webhookEvents.js    the verified-event queue and its guards
 *   ./facebookLeads/autoMessages.js     admin-editable auto-SMS config
 *   ./facebookLeads/recruiterMessages.js  per-recruiter auto-SMS overrides
 *   ./facebookLeads/smsMirrors.js       the two-way SMS mirror ledger
 *   ./facebookLeads/recruiterDm.js      the leads bot in a recruiter's private chat
 *
 * Nothing but re-exports belongs here — see CLAUDE.md → Module design.
 */
const connectSessions = require('./facebookLeads/connectSessions');
const pageConnections = require('./facebookLeads/pageConnections');
const webhookEvents = require('./facebookLeads/webhookEvents');
const autoMessages = require('./facebookLeads/autoMessages');
const recruiterMessages = require('./facebookLeads/recruiterMessages');
const smsMirrors = require('./facebookLeads/smsMirrors');
const recruiterDm = require('./facebookLeads/recruiterDm');

module.exports = {
  ...connectSessions,
  ...pageConnections,
  ...webhookEvents,
  ...autoMessages,
  ...recruiterMessages,
  ...smsMirrors,
  ...recruiterDm,
};
