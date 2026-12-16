import { afterEach, describe, expect, it } from 'bun:test';

import { resolveMapSpec } from '../../shared/mapSpec.ts';
import { roomPasswordAllowed } from '../src/roomAccess.ts';
import { MapCatalog } from '../src/mapCatalog.ts';
import type { Room } from '../src/Room.ts';

const ENV_NAME = 'FPS_TEST_ROOMACCESS_PASSWORD';
const room = (passwordEnv?: string): Room => ({ spec: { passwordEnv } }) as Room;

afterEach((): void => {
  delete process.env[ENV_NAME];
  delete process.env.FPS_BOTLAB_PASSWORD;
});

describe('room password gate', (): void => {
  it('parses only env-var shaped passwordEnv names', (): void => {
    expect(resolveMapSpec({ passwordEnv: ENV_NAME }).passwordEnv).toBe(ENV_NAME);
    expect(resolveMapSpec({ passwordEnv: 'lowercase' }).passwordEnv).toBeUndefined();
    expect(resolveMapSpec({ passwordEnv: 'FPS_BAD;DROP' }).passwordEnv).toBeUndefined();
  });

  it('opens unprotected rooms and fails closed when the env secret is missing', (): void => {
    expect(roomPasswordAllowed(room(undefined), {}, false)).toBe(true);
    expect(roomPasswordAllowed(room(ENV_NAME), { roomPassword: 'x' }, false)).toBe(false);
  });

  it('accepts the exact password and rejects wrong or oversized values', (): void => {
    process.env[ENV_NAME] = 'correct horse';
    expect(roomPasswordAllowed(room(ENV_NAME), { roomPassword: 'correct horse' }, false)).toBe(true);
    expect(roomPasswordAllowed(room(ENV_NAME), { roomPassword: 'wrong' }, false)).toBe(false);
    expect(roomPasswordAllowed(room(ENV_NAME), { roomPassword: `correct horse${'x'.repeat(300)}` }, false)).toBe(false);
  });

  it('trusted admin joins bypass the room password', (): void => {
    process.env[ENV_NAME] = 'correct horse';
    expect(roomPasswordAllowed(room(ENV_NAME), {}, true)).toBe(true);
  });

  it('the standing botlab seed stays off until its env secret exists', (): void => {
    expect(new MapCatalog().standingRooms()).not.toContain('botlab-1');
    process.env.FPS_BOTLAB_PASSWORD = 'easytest';
    expect(new MapCatalog().standingRooms()).toContain('botlab-1');
  });
});
