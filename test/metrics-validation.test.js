const assert = require('node:assert/strict');
const test = require('node:test');

const { findMissingMetricFields } = require('../routes/metrics');

const validPayload = () => ({
  system: { uptime_seconds: 1234567 },
  cpu: { percent: 12.4, load_average: { '1min': 0.5, '5min': 0.4, '15min': 0.3 } },
  memory: { percent: 38.2, used_gb: '12.2', total_gb: '32.0' },
  disk: { percent: 44, used_gb: 225.3, total_gb: 512 },
  network: { eth0: { sent_mbps: 1, recv_mbps: 2 } },
  gpu: { available: false, gpus: [] }
});

test('a complete agent payload reports no missing fields', () => {
  assert.deepEqual(findMissingMetricFields(validPayload()), []);
});

test('numeric strings are accepted', () => {
  const payload = validPayload();
  payload.cpu.percent = '12.4';
  payload.disk.percent = '44';
  assert.deepEqual(findMissingMetricFields(payload), []);
});

test('a wrong endpoint answering 200 is rejected', () => {
  // The exact case that used to render as a healthy "Live" card.
  assert.deepEqual(findMissingMetricFields({ status: 'ok' }), [
    'system.uptime_seconds',
    'cpu.percent',
    'memory.percent',
    'disk.percent'
  ]);
});

test('non-object payloads are rejected', () => {
  for (const payload of [null, undefined, 'ok', 42, [], [{ cpu: { percent: 1 } }]]) {
    assert.equal(findMissingMetricFields(payload).length, 4, `expected rejection for ${JSON.stringify(payload)}`);
  }
});

test('a single non-numeric reading is reported', () => {
  const payload = validPayload();
  payload.cpu.percent = null;
  assert.deepEqual(findMissingMetricFields(payload), ['cpu.percent']);

  const blank = validPayload();
  blank.memory.percent = '';
  assert.deepEqual(findMissingMetricFields(blank), ['memory.percent']);

  const bool = validPayload();
  bool.disk.percent = true;
  assert.deepEqual(findMissingMetricFields(bool), ['disk.percent']);
});

test('a missing section is reported', () => {
  const payload = validPayload();
  delete payload.disk;
  assert.deepEqual(findMissingMetricFields(payload), ['disk.percent']);
});
