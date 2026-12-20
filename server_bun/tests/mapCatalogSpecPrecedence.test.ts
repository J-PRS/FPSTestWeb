import { describe, it, expect } from 'bun:test';
import { MapCatalog } from '../src/mapCatalog.ts';
import { resolveMapSpec } from '../../shared/mapSpec.ts';

// Precedence pin (2026-12-20): an explicit hosted map must beat the
// numbered room-name inheritance. Mode-named mints (ctf-2) otherwise
// inherit ctf.json before the map argument is consulted, and hosting
// raindance_nef silently landed on the hidden test ground instead.

describe('mapCatalog spec precedence', () => {
  const cat = new MapCatalog();
  const load = (name: string): ReturnType<typeof cat.loadMapSpec> => {
    if (name === 'ctf') {return resolveMapSpec({ mode: 'ctf', terrain: 'ctf.bin' });}
    if (name === 'raindance_nef') {return resolveMapSpec({ mode: 'ctf', terrain: 't2/raindance_nef/terrain.bin' });}
    return undefined;
  };
  (cat as unknown as { loadMapSpec: typeof load }).loadMapSpec = load;

  it('explicit map outranks numbered room-name inheritance', () => {
    const { spec, src } = cat.specFor('ctf-2', 'ctf', 'raindance_nef');
    expect(src).toBe('raindance_nef');
    expect(spec?.terrain).toBe('t2/raindance_nef/terrain.bin');
  });

  it('bare joins still inherit the room-base spec', () => {
    const { spec, src } = cat.specFor('ctf-2', 'ctf', '');
    expect(src).toBe('ctf');
    expect(spec?.terrain).toBe('ctf.bin');
  });
});
