/**
 * The admin API client.
 *
 * This file is a re-export façade: `import * as api from "./api"` keeps
 * working unchanged, and every call still resolves to the same name. The
 * implementations live in ./api/<domain>.js, one module per feature area,
 * mirroring the server route modules they talk to.
 *
 * Add new calls to the domain module they belong to and export them from
 * there — this file only forwards.
 */

export * from './api/auth';
export * from './api/groups';
export * from './api/questions';
export * from './api/broadcast';
export * from './api/media';
export * from './api/scheduled';
export * from './api/leads';
export * from './api/messageManager';
export * from './api/birthdays';
export * from './api/companyEmployees';
export * from './api/facebookLeads';
export * from './api/mileageBonus';
export * from './api/homeTime';
export * from './api/groupAccess';
export * from './api/bot';
export * from './api/settings';
export * from './api/dispatchBoard';
export * from './api/safetyApprovals';
export * from './api/hiringCdl';
export * from './api/truckPhotos';
export * from './api/recruiterAssistant';
export * from './api/samsara';
export * from './api/notifications';
export * from './api/control';
export * from './api/recruitingKnowledge';
export * from './api/recruitingHours';
export * from './api/retention';
export * from './api/learning';
export * from './api/systems';
export * from './api/recruiters';
export * from './api/liveLocations';
export * from './api/operations';
export * from './api/ai';
export * from './api/safetyMusic';
export * from './api/system';
export * from './api/grossRace';
export * from './api/grossRaceSafety';
export * from './api/metaCrm';
export * from './api/boardBitrix';
export * from './api/adminUsers';
export * from './api/autoReactions';
export * from './api/appSecrets';
export * from './api/activityLog';
