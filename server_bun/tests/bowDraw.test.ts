import { test, expect } from 'bun:test';
import { BowDrawLedger } from '../src/bowDraw.ts';
import { WeaponType } from '../../shared/weapons.ts';

const LB = WeaponType.Longbow as number;

const mk = () => {
  const hbs: string[] = [];
  const ledger = new BowDrawLedger({ uplinkBiasOf: () => 0, hb: (k) => hbs.push(k) });
  return { ledger, hbs };
};

test('causal drawMs consumes to a full-frac-ish charge and counts the census key', () => {
  const { ledger, hbs } = mk();
  // weaponType LB = Longbow (chargeDraw row) - resolved from the table, not hardcoded frac
  const frac = ledger.consume('p', LB, 1500);
  expect(frac).toBeGreaterThan(0.5);
  expect(hbs).toContain('shot.bowChargeDrawMs');
});

test('no drawMs and no banked draw falls to the zero-tap floor', () => {
  const { ledger, hbs } = mk();
  expect(ledger.consume('p', LB)).toBe(0);
  expect(hbs).toContain('shot.bowChargeZero');
});

test('banked draw without causal drawMs rides the edge fallback, not zero', () => {
  const { ledger, hbs } = mk();
  ledger.begin('p', LB, false, { weaponType: LB });
  const frac = ledger.consume('p', LB);
  expect(frac).toBeGreaterThanOrEqual(0);
  expect(hbs).toContain('shot.bowChargeEdgeFallback');
  expect(hbs).not.toContain('shot.bowChargeZero');
});

test('a banked draw never survives clear() into a later loose', () => {
  const { ledger, hbs } = mk();
  ledger.begin('p', LB, false, { weaponType: LB });
  ledger.clear('p');
  expect(ledger.consume('p', LB)).toBe(0);
  expect(hbs).toContain('shot.bowChargeZero');
});
