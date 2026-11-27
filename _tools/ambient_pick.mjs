// _tools/ambient_pick.mjs - prints "<map> <mode>" for today's ambient soak.
// Rotating coverage: a fixed broadside default hid a map-dependent geometry
// slope for days (2026-11-27). rimrock restricts modes so it pairs headhunt.
// Mode diversity matters as much as map: rabbit/tdm exercise distinct
// server paths (gems, neutral-flag logic) - verified clean 2026-11-27.
const ROTATION = [['broadside', 'ctf'], ['buttes', 'ctf'], ['caldera', 'ctf'], ['rimrock', 'headhunt'], ['bastion', 'ctf'], ['broadside', 'rabbit'], ['buttes', 'tdm']];
const pick = ROTATION[Math.floor(Date.now() / 86400000) % ROTATION.length];
console.log(pick.join(' '));
