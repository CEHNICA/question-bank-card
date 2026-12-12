const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');

const source = readFileSync(join(__dirname, 'eagle', 'workbench.js'), 'utf8');
const start = source.indexOf('    async function migrateLocalQuestionAnnotations()');
const end = source.indexOf('\n    /**', start);
assert.ok(start >= 0 && end > start, 'find the production migration function');

function harness(entries, getResponse) {
  const state = { entries, requests: [], markers: [] };
  const migrate = runInNewContext(source.slice(start, end) + '\nmigrateLocalQuestionAnnotations', {
    localStorage: {
      getItem: () => state.markers.at(-1),
      setItem: (_key, value) => state.markers.push(value),
    },
    EAGLE_ANNOTATIONS_MIGRATED_KEY: 'test-migration',
    readQuestionAnnotations: () => structuredClone(state.entries),
    writeQuestionAnnotations: next => { state.entries = structuredClone(next); },
    isPublicationId: () => true,
    questionsData: [],
    API_BASE: '',
    window: { location: { href: 'http://localhost/' } },
    fetch: async (_url, req) => {
      state.requests.push(JSON.parse(req.body));
      return getResponse(state);
    },
  });
  return { state, migrate };
}

const url = 'https://example.org/watch?v=1&t=37';
const confirmed = { name: '例题', note: '先看条件', links: [{ url }] };
const response = body => ({ ok: true, json: async () => body });

test('cleans only fields confirmed by exact readback, not all known IDs', async () => {
  const { state, migrate } = harness({
    ok: { url, name: '例题', note: ' 先看条件 ' },
    rejected: { url: 'not-an-http-url' },
    unknown: { url },
    conflict: { url, name: '本机名称', note: '本机备注' },
    timestampOnly: { url },
  }, () => response({
    known: ['ok', 'rejected', 'conflict', 'timestampOnly'],
    updated: {
      ok: confirmed,
      conflict: { ...confirmed, name: '数据库名称', links: [{ url: url + '0' }] },
      timestampOnly: { links: [{ url, t: 50 }] },
    },
  }));
  await migrate();
  assert.deepEqual(state.entries, {
    rejected: { url: 'not-an-http-url' },
    unknown: { url },
    conflict: { url, name: '本机名称', note: '本机备注' },
    timestampOnly: { url },
  });
  assert.deepEqual(state.markers, []);
  await migrate();
  assert.equal(state.requests[1].items.some(item => item.id === 'ok'), false);
  assert.equal(state.requests[1].items.length, 4);
});

test('preserves changes made while the request is pending', async () => {
  const newUrl = 'https://example.org/replacement';
  const { state, migrate } = harness({ edited: { url, name: '例题' } }, state => {
    state.entries.edited.url = newUrl;
    return response({ updated: { edited: confirmed } });
  });
  await migrate();
  assert.deepEqual(state.entries, { edited: { url: newUrl } });
  assert.deepEqual(state.markers, []);
});

test('marks complete only when all eligible fields have been confirmed', async () => {
  const { state, migrate } = harness({ same: { url } }, () => response({
    migrated: 0, updated: { same: confirmed },
  }));
  await migrate();
  await migrate();
  assert.deepEqual(state.entries, {});
  assert.deepEqual(state.markers, ['1']);
  assert.equal(state.requests.length, 1);
});

test('keeps local entries if readback is unavailable', async () => {
  const { state, migrate } = harness({ same: { url } }, () => ({ ok: false }));
  await migrate();
  assert.deepEqual(state.entries, { same: { url } });
  assert.deepEqual(state.markers, []);
});
