const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  SYSTEM_PREFERENCE,
  THEMES,
  normalizePreference,
  resolveTheme,
  getThemeMeta,
  getNextThemeId
} = require('../public/js/themes');

test('built-in themes have unique IDs, valid schemes, and preview palettes', () => {
  assert.ok(THEMES.length >= 6, 'expected at least 6 default themes');

  const ids = new Set();
  for (const theme of THEMES) {
    assert.ok(typeof theme.id === 'string' && theme.id.length > 0);
    assert.ok(!ids.has(theme.id), `duplicate theme id: ${theme.id}`);
    ids.add(theme.id);

    assert.ok(typeof theme.name === 'string' && theme.name.length > 0);
    assert.ok(typeof theme.subtitle === 'string' && theme.subtitle.length > 0);
    assert.ok(theme.scheme === 'light' || theme.scheme === 'dark');

    for (const key of ['paper', 'panel', 'rule', 'ink', 'ok', 'warn', 'crit']) {
      assert.match(theme.preview[key], /^#[0-9a-f]{6}$/i, `${theme.id}.preview.${key} should be a hex color`);
    }
  }
});

test('every built-in theme is defined in src/css/app.css and compiled public/css/app.css', () => {
  const sourceCss = fs.readFileSync(path.join(__dirname, '..', 'src', 'css', 'app.css'), 'utf8');
  const compiledCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');

  for (const theme of THEMES) {
    const selector = `[data-theme="${theme.id}"]`;
    assert.ok(sourceCss.includes(selector), `missing ${selector} in src/css/app.css`);
    assert.ok(
      compiledCss.includes(`[data-theme="${theme.id}"]`) || compiledCss.includes(`[data-theme=${theme.id}]`),
      `missing ${selector} in compiled public/css/app.css`
    );
  }
});

test('normalizePreference accepts system and valid themes, falling back to system', () => {
  assert.equal(normalizePreference('system'), SYSTEM_PREFERENCE);
  for (const theme of THEMES) {
    assert.equal(normalizePreference(theme.id), theme.id);
  }
  for (const invalid of [null, undefined, '', 'unknown', 123]) {
    assert.equal(normalizePreference(invalid), SYSTEM_PREFERENCE);
  }
});

test('resolveTheme maps system by OS dark preference and preserves explicit themes', () => {
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('unknown', true), 'dark');

  for (const theme of THEMES) {
    assert.equal(resolveTheme(theme.id, false), theme.id);
    assert.equal(resolveTheme(theme.id, true), theme.id);
  }
});

test('getNextThemeId cycles through all built-in themes and wraps around', () => {
  let current = THEMES[0].id;
  const visited = [current];

  for (let i = 1; i < THEMES.length; i += 1) {
    current = getNextThemeId(current);
    visited.push(current);
  }

  assert.deepEqual(visited, THEMES.map((t) => t.id));
  assert.equal(getNextThemeId(current), THEMES[0].id);
  assert.equal(getNextThemeId('nonexistent'), THEMES[0].id);
});

test('getThemeMeta returns matching metadata or falls back to the default light theme', () => {
  assert.equal(getThemeMeta('phosphor').name, 'Phosphor');
  assert.equal(getThemeMeta('phosphor').scheme, 'dark');
  assert.equal(getThemeMeta('blueprint').scheme, 'light');
  assert.equal(getThemeMeta('unknown').id, THEMES[0].id);
});
