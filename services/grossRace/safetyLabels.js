/**
 * What a Samsara safety event is called on the race screens, and which ones
 * they show. Pure. docs/architecture/gross-race-safety-events.md.
 *
 * The behaviour is Samsara's own label as samsara-integration recorded it in
 * `driver_safety_events.behavior` (camelCase: `followingDistance`, `braking`,
 * `harshTurn`, `crash`, …). The screens are in English, like the boards.
 */

const LABELS = Object.freeze({
  followingDistance: 'Following too close',
  unsafeParking: 'Unsafe parking',
  harshTurn: 'Harsh turn',
  braking: 'Harsh braking',
  harshBrake: 'Harsh braking',
  acceleration: 'Harsh acceleration',
  harshAccel: 'Harsh acceleration',
  crash: 'Crash',
  forwardCollisionWarning: 'Forward collision warning',
  nearCollision: 'Near collision',
  rollingStop: 'Rolling stop',
  speeding: 'Speeding',
  mobileUsage: 'Phone use',
  drowsy: 'Drowsy driving',
  laneDeparture: 'Lane departure',
  noSeatbelt: 'No seat belt',
});

/** Hidden until the owner chooses otherwise (migration 0125's default). */
const DEFAULT_HIDDEN = Object.freeze(['unsafeParking']);

/** The labels the settings page offers even before Samsara reported one. */
const COMMON = Object.freeze([
  'crash', 'forwardCollisionWarning', 'braking', 'harshTurn', 'followingDistance', 'unsafeParking',
]);

const BEHAVIOR = /^[A-Za-z][A-Za-z0-9_ -]{0,63}$/;

/** "Harsh braking" for `braking`; an unknown label in words ("someNewThing" → "Some new thing"). */
function behaviorLabel(behavior) {
  const raw = String(behavior || '').trim();
  if (LABELS[raw]) return LABELS[raw];
  const words = raw.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Safety event';
}

/** Whether the screens show this behaviour, given the labels the owner hid. */
function isShown(behavior, hidden) {
  return Boolean(behavior) && !(hidden || []).includes(String(behavior));
}

/** A saved list of hidden behaviours: labels only, no repeats, at most 50. Throws on anything else. */
function normaliseHidden(value) {
  if (!Array.isArray(value)) throw new TypeError('hiddenBehaviors must be a list');
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !BEHAVIOR.test(item)) throw new TypeError('hiddenBehaviors holds an invalid label');
    if (!out.includes(item)) out.push(item);
  }
  if (out.length > 50) throw new TypeError('hiddenBehaviors is too long');
  return out;
}

module.exports = { LABELS, DEFAULT_HIDDEN, COMMON, behaviorLabel, isShown, normaliseHidden };
