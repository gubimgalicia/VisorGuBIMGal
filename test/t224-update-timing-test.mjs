import assert from 'node:assert/strict';
import {
  PATIENCE_MS,
  QUIET_EDITING_MS,
  QUIET_MS,
  SHORT_QUIET_MS,
  isQuiet,
  shouldRecheck,
  versionToOffer
} from '../src/ui/components/updateTiming.ts';

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`PASS ${name}`);
  passed++;
}

const found = (availableVersion, state = 'available') => ({
  supported: true,
  channel: 'beta',
  currentVersion: '0.1.0',
  state,
  update: { channel: 'beta', currentVersion: '0.1.0', availableVersion, tag: '', pubDate: '', notes: '' }
});

test('a new version is offered until it is put off, and the next one again', () => {
  assert.equal(versionToOffer(found('0.2.0'), null), '0.2.0');
  assert.equal(versionToOffer(found('0.2.0'), '0.2.0'), null);
  assert.equal(versionToOffer(found('0.3.0'), '0.2.0'), '0.3.0');
});

test('nothing is offered in the browser, without an update or while one installs', () => {
  assert.equal(versionToOffer({ ...found('0.2.0'), supported: false }, null), null);
  assert.equal(versionToOffer({ ...found('0.2.0'), update: undefined }, null), null);
  for (const state of ['idle', 'checking', 'up-to-date', 'downloading', 'installing', 'error']) {
    assert.equal(versionToOffer(found('0.2.0', state), null), null, state);
  }
});

test('an open app asks again, but never over an update already found or running', () => {
  for (const state of ['idle', 'up-to-date', 'error']) assert.equal(shouldRecheck(state), true, state);
  for (const state of ['checking', 'available', 'downloading', 'installing']) {
    assert.equal(shouldRecheck(state), false, state);
  }
});

test('the pop-up waits for a pause, longer in a text field', () => {
  assert.equal(isQuiet(QUIET_MS - 1, false), false);
  assert.equal(isQuiet(QUIET_MS, false), true);
  assert.equal(isQuiet(QUIET_MS, true), false);
  assert.equal(isQuiet(QUIET_EDITING_MS, true), true);
});

test('whoever never stops gets it at a short pause, but not while writing', () => {
  assert.equal(isQuiet(SHORT_QUIET_MS, false, PATIENCE_MS - 1), false);
  assert.equal(isQuiet(SHORT_QUIET_MS - 1, false, PATIENCE_MS), false);
  assert.equal(isQuiet(SHORT_QUIET_MS, false, PATIENCE_MS), true);
  assert.equal(isQuiet(QUIET_MS, true, PATIENCE_MS), false);
});

console.log(`\nt224-update-timing-test: ${passed}/${passed} pass`);
