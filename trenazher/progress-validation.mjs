export class RequestError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const invalid = () => { throw new RequestError(400, 'invalid_payload'); };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hashPattern = /^[0-9a-f]{64}$/;
export const isUuid = value => typeof value === 'string' && uuidPattern.test(value);
export const isToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const isHash = value => typeof value === 'string' && hashPattern.test(value);
const isCount = value => Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000;
const isDay = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T12:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
export function objectKeys(value, required, optional = []) {
  if (!value || Array.isArray(value) || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  const keys = Object.keys(value);
  if (required.some(key => !Object.hasOwn(value, key)) || keys.some(key => !required.includes(key) && !optional.includes(key))) invalid();
  return value;
}
function hashList(list, maximum) {
  if (!Array.isArray(list) || list.length > maximum || list.some(id => !isHash(id)) || new Set(list).size !== list.length) invalid();
}
function records(value, limit, keyTest) {
  if (!value || Array.isArray(value) || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  const entries = Object.entries(value);
  if (entries.length > limit || entries.some(([key]) => !keyTest(key))) invalid();
  return entries;
}
function snapshot(value) {
  objectKeys(value, ['topics', 'activity', 'reviews', 'passed']);
  for (const [, topic] of records(value.topics, 1000, isHash)) {
    objectKeys(topic, ['total', 'wrong', 'miss'], ['lastDay']);
    if (!isCount(topic.total) || !isCount(topic.wrong) || topic.wrong > topic.total || (topic.lastDay !== undefined && !isDay(topic.lastDay))) invalid();
    hashList(topic.miss, 10_000);
  }
  for (const [, day] of records(value.activity, 4000, isDay)) {
    objectKeys(day, ['answers', 'correct']);
    if (!isCount(day.answers) || !isCount(day.correct) || day.correct > day.answers) invalid();
  }
  for (const [, review] of records(value.reviews, 10_000, isHash)) {
    objectKeys(review, ['topicId', 'due', 'stage']);
    if (!isHash(review.topicId) || !isDay(review.due) || !Number.isInteger(review.stage) || review.stage < 0 || review.stage > 2) invalid();
  }
  hashList(value.passed, 1000);
}
export function validateEvent(event) {
  if (!event || !isUuid(event.id) || !isDay(event.day)) invalid();
  if (event.kind === 'answer') {
    objectKeys(event, ['id', 'kind', 'topicId', 'exerciseId', 'day', 'correct', 'mode']);
    if (!isHash(event.topicId) || !isHash(event.exerciseId) || typeof event.correct !== 'boolean' || !['normal', 'weak', 'review', 'revise'].includes(event.mode)) invalid();
  } else if (event.kind === 'correction') {
    objectKeys(event, ['id', 'kind', 'targetId', 'day']);
    if (!isUuid(event.targetId)) invalid();
  } else if (event.kind === 'complete') {
    objectKeys(event, ['id', 'kind', 'topicId', 'day']);
    if (!isHash(event.topicId)) invalid();
  } else if (event.kind === 'reset') {
    objectKeys(event, ['id', 'kind', 'day']);
  } else if (event.kind === 'seed') {
    objectKeys(event, ['id', 'kind', 'snapshot', 'day']);
    snapshot(event.snapshot);
  } else invalid();
  return event;
}
export function validateEvents(body) {
  objectKeys(body, ['events']);
  if (!Array.isArray(body.events) || !body.events.length || body.events.length > 100) invalid();
  body.events.forEach(validateEvent);
  if (body.events.some(e => e.kind === 'seed') && body.events.length !== 1) invalid();
  return body.events;
}
// Stable payload encoding makes idempotence independent of JSON property order.
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
