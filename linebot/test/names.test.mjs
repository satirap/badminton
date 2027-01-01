import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { slipNorm, slipKeys, slipNameKeys } from '../lib/core.js';

export const FIXTURE = JSON.parse(fs.readFileSync(new URL('./names-fixture.json', import.meta.url), 'utf8'));

test('slipNorm fixtures', () => { for(const [i, o] of FIXTURE.norm) assert.equal(slipNorm(i), o); });
test('slipKeys fixtures', () => { for(const [i, o] of FIXTURE.keys) assert.deepEqual(slipKeys(i), o); });
test('slipNameKeys fixtures', () => { for(const [i, o] of FIXTURE.nameKeys) assert.deepEqual(slipNameKeys(i), o); });

test('payment.html has identical slipNorm/slipKeys/slipNameKeys/payRoot/payGroup/sessionBilling/amountOwed source (keep in sync)', () => {
  const html = fs.readFileSync(new URL('../../payment.html', import.meta.url), 'utf8');
  const core = fs.readFileSync(new URL('../lib/core.js', import.meta.url), 'utf8');
  const body = (src, name) => {
    const m = new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}`).exec(src);
    assert.ok(m, name); return m[0].replace(/\s+/g, '');
  };
  for(const n of ['slipNorm', 'slipKeys', 'slipNameKeys', 'payRoot', 'payGroup', 'sessionBilling', 'amountOwed']) assert.equal(body(html, n), body(core, n), n);
});
