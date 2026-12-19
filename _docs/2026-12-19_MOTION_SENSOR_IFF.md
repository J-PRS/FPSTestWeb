# Motion Sensor IFF

The motion sensor uses the existing server-owned IFF contact path instead of
painting a large red ground ring at each detection.

## Detection and sharing

- The server scans every 1.5 seconds for hostile, living, unprotected players
  within 45 meters. It uses movement-simulation velocity and detects speeds
  above 0.5 m/s.
- The scan does not require line of sight and does not filter cloak. Standing
  still drops the target from new scans.
- In team modes, contacts are shared with eligible teammates. In teamless
  modes, only the sensor owner receives them. The server sends each player's
  intel set directly to that player.
- Motion scans no longer emit the room-wide `sensorPing` event. Base sensor
  mast pings are unchanged.

## Client presentation

The client renders the authorized contact through its existing enemy IFF
marker. Cloaked enemies have no live position in the ordinary enemy tick
stream, so the marker uses the position from the fresh server intel contact
while the cloak is hidden. The sensor does not uncloak the target or send a
detection notification to them. A stopped target becomes last-known intel and
expires with the server contact.

## Validation

- `cd server_bun && bun test tests/scenarios/intelSensors.test.ts`
- `cd client && ./node_modules/.bin/tsc --noEmit`
