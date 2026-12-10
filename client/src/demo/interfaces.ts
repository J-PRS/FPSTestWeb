// Interfaces for demo system integration.
// Game systems implement these to feed data without direct coupling.

export interface IPlayerDataProvider {
  posX: number; posY: number; posZ: number;
  velX: number; velY: number; velZ: number;
  yaw: number;
  pitch: number;
  // Held weapon, stamped into every frame so replays can rebuild the
  // viewmodel - demos stay loadable even if the weapon is deleted later.
  weaponType: number;
  health: number;
  armor: number;
}

export interface IInputProvider {
  inputFlags: number;    // bitmask of InputFlags
  mouseDeltaX: number;
  mouseDeltaY: number;
  jetpackFlags: number;  // bitmask of JetpackFlags
  jetpackFuel: number;
}

export interface Vec3 {
  x: number; y: number; z: number;
}
