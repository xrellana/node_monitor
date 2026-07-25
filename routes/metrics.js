const express = require('express');
const axios = require('axios');
const router = express.Router();
const db = require('../models/database');

async function mapWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, Number(concurrency) || 1);
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runNext() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => runNext()
  );

  await Promise.all(workers);
  return results;
}

// The dashboard can only render a reading that carries these core fields. A URL
// that answers 200 with something else (wrong endpoint, an error page that
// happens to parse as JSON) must be reported as a failure rather than cached and
// presented as a healthy server.
const REQUIRED_METRIC_FIELDS = [
  ['system', 'uptime_seconds'],
  ['cpu', 'percent'],
  ['memory', 'percent'],
  ['disk', 'percent']
];

function isNumeric(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string' && value.trim() !== '') return Number.isFinite(Number(value));
  return false;
}

function findMissingMetricFields(payload) {
  const allFields = REQUIRED_METRIC_FIELDS.map(([group, key]) => `${group}.${key}`);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return allFields;
  }

  return REQUIRED_METRIC_FIELDS
    .filter(([group, key]) => {
      const section = payload[group];
      if (!section || typeof section !== 'object') return true;
      return !isNumeric(section[key]);
    })
    .map(([group, key]) => `${group}.${key}`);
}

function invalidPayloadResult(serverId, missing, url) {
  return {
    serverId,
    error: `Malformed metrics payload (missing or non-numeric: ${missing.join(', ')})`,
    invalidPayload: true,
    url
  };
}

async function fetchMetrics(serverId) {
  const server = await db.getServerById(serverId);
  if (!server) {
    return { serverId, error: 'Server not found' };
  }

  const cached = await db.getCachedMetrics(serverId, 1);
  if (cached) {
    // Rows written before validation existed may still be malformed.
    const missing = findMissingMetricFields(cached);
    if (missing.length > 0) {
      return invalidPayloadResult(serverId, missing, server.url);
    }
    return { serverId, data: cached, cached: true };
  }

  try {
    const response = await axios.get(server.url, {
      timeout: 5000,
      maxContentLength: 1024 * 1024,
      headers: {
        'User-Agent': 'Server-Monitor-Backend/1.0'
      }
    });

    const missing = findMissingMetricFields(response.data);
    if (missing.length > 0) {
      // Deliberately not cached: caching it would make the bad state persist
      // across polls instead of being re-evaluated on the next request.
      return invalidPayloadResult(serverId, missing, server.url);
    }

    await db.cacheMetrics(serverId, response.data);
    return { serverId, data: response.data, cached: false };
  } catch (error) {
    return {
      serverId,
      // Node reports a connect failure against a host that resolves to several
      // addresses as an AggregateError whose message is empty. Falling back to
      // the code keeps this field truthy: an empty string reads as "no error"
      // to the caller below, which then answers 200 with an empty body and the
      // dashboard mislabels a dead host as one returning junk.
      error: error.message || error.code || 'Request failed',
      code: error.code,
      status: error.response?.status,
      url: server.url
    };
  }
}

// 代理获取metrics数据
router.get('/metrics/:serverId', async (req, res) => {
  try {
    const result = await fetchMetrics(req.params.serverId);
    if (result.error === 'Server not found') {
      return res.status(404).json({ error: result.error });
    }
    // Distinct from an unreachable host: the agent answered, its payload is unusable.
    if (result.invalidPayload) {
      return res.status(502).json({ error: result.error, reason: 'invalid_payload' });
    }
    if (result.error) {
      throw Object.assign(new Error(result.error), {
        code: result.code,
        response: result.status ? { status: result.status } : undefined,
        url: result.url
      });
    }

    res.json(result.data);
  } catch (error) {
    console.error(`Error fetching metrics for server ${req.params.serverId}:`, error.message);
    
    let errorMessage = 'Failed to fetch metrics';
    if (error.code === 'ECONNREFUSED') {
      errorMessage = 'Connection refused';
    } else if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
      errorMessage = 'Connection timeout';
    } else if (error.response) {
      errorMessage = `HTTP ${error.response.status}`;
    }

    res.status(500).json({ 
      error: errorMessage,
      details: error.message 
    });
  }
});

// 批量获取metrics（用于轮询）
router.post('/metrics/batch', async (req, res) => {
  try {
    const { serverIds } = req.body;
    
    if (!Array.isArray(serverIds)) {
      return res.status(400).json({ error: 'serverIds must be an array' });
    }

    const maxBatchSize = Number(process.env.METRICS_BATCH_MAX || 100);
    if (serverIds.length > maxBatchSize) {
      return res.status(400).json({ error: `serverIds cannot exceed ${maxBatchSize}` });
    }

    const concurrency = Number(process.env.METRICS_BATCH_CONCURRENCY || 5);
    const results = await mapWithConcurrency(serverIds, concurrency, fetchMetrics);
    res.json(results);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
module.exports.mapWithConcurrency = mapWithConcurrency;
module.exports.findMissingMetricFields = findMissingMetricFields;
