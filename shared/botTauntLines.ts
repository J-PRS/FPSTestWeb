// Line tables for botTaunts - pure string data, split out so the
// chatter logic file stays under the file-length cap. Entries carry
// template slots ({v} victim, {d} direction, {h} hazard) filled at speak time.

export const KILL_LINES = [
  'wp',
  'ez {v}',
  'ez kill',
  'nice catch {v}',
  'gotcha {v}',
  'sorry',
  're',
  'close one',
  'ty for standing still {v}',
  'lucked out',
  '{v} walked into that',
  'gg {v}',
  'deleted {v}',
  'sent {v} back to spawn',
  'outplayed',
  'read {v} like a book',
  'sit down {v}',
  'that one was free',
  'catch these discs {v}',
  'ski faster {v}',
  'not even close',
  'who taught {v} to ski',
  'refunded {v}',
  'freight train, no brakes',
  'owned {v}',
  'piece of cake',
  'all skill no luck',
  'nothing personal {v}',
  'get good {v}',
  'see you in 5 seconds {v}',
  'ns',
  'midair',
  'air-mailed {v}',
  'lead the target {v}',
  'grounded {v}',
  'down you go {v}',
  'popped',
  'noted',
  'ski school dropout {v}',
  'gg no re {v}',
  'took the scenic route to spawn',
  'caught {v} mid-route',
  // Era deep cuts - Quake lobby-speak, Tribes jargon, forum culture
  'LPB diff',              // low-ping-bastard - canonical Quake insult
  'disc\'d {v}',
  'gibbed {v}',
  'blue plate special {v}',// the spinfusor disc's actual community name
  'ski or die {v}',
  'schooled {v}',
  'served {v}',
  'pwnd',
  'llama {v}',             // slow-cap insult - THE Tribes word
  'camp harder {v}',
  'MA\'d {v}',               // mid-air callout - the crown jewel frag
  'BB\'d {v}',               // body block
  'rolled {v}',
  'chaser down',              // the carrier-hunter role, humbled
  'TM cleared',               // turret monkey / farmer down
  'farmer got farmed',
  'ski free {v}',             // SkiFree - same Windows era, same snow
  'see you at the stand {v}',
  'spammed {v} from beyond LOS', // mortar spam - T2's dirtiest word
  'KS? earned',               // kill-steal accusation, refused
];

export const DEATH_LINES = [
  'wp {k}',
  'nice',
  'gg',
  'lag',
  'fair',
  'ow',
  'again {k}',
  'deserved',
  'walked into that',
  'yep',
  'bs',
  'lucky {k}',
  'ran out of luck',
  'my ping spiked',
  'that was my warmup death',
  'remind me to dodge next time',
  'decent shot {k}',
  'i let {k} have that one',
  'respawning in style',
  'report {k}',
  'ok {k} is on the list now',
  'shazbot',
  'ns {k}',
  'wd',
  'noted',
  'good read {k}',
  'skied into it',
  'full send',
  'my bad',
  'tilted',
  // Era deep cuts - accusations every 90s/00s lobby ran on
  'hax',
  'aimbot much {k}',
  'wallhack {k}',
  'interp got me',
  'warped into it',
  'host advantage',
  'pb pls',                // PunkBuster false-kick folklore
  'zounds',                // Thresh-era Quake
  'LPB wins again',
  'camper got me',
  'spawn roulette',
  'MAMD?? {k} showoff',       // mid-air mine-disc - the unicorn shot
  'played it like a llama',
  'HOF\'d into it',          // ran face-first into Heavy on Flag
  'sick route {k}',           // capper compliment even in death
];

export const ENV_DEATH_LINES = [
  'who put a wall there',
  'meant to do that',
  'fat fingered',
  'terrain won',
  'missed the jump',
  'the ground came out of nowhere',
  'gravity is cheating',
  'that slope moved',
  'i clipped the air',
  'tactical reset',
  'i died on my own terms',
  'gravity 1 me 0',
  'physics tax',
  'the mountain bites',
  'skied too hard',
  'full send, no landing',
  'shazbot',
  'SkiFree\'d into the yeti', // same Windows CD, same snow physics
  'failed the DJ',            // disc-jump - speed at the cost of hull
  'terrain TK',
  'disc-jumped into orbit',
  'crater diff',
];

export const SPREE_LINES = [
  'ok that was a run',
  'still alive somehow',
  'whew',
  'they keep lining up',
  'someone call an exterminator',
  'this is fine',
  'ez lobby honestly',
  'i could do this all day',
  'woohoo',
  'route is clear',
  'snowballing',
  'untouchable today',
  // UT announcer canon - the spree ladder as self-report
  'rampage',
  'dominating',
  'unstoppable',
  'godlike',
  'm-m-monster kill',
  'wicked sick',
];

// ---- Situation pools - brains emit event kinds (BrainOut.say), hosts
// resolve them through `chatter()` so the cooldown gate applies to all. ----

/** Fresh target acquired - hunt went null→player enemy this think. */
export const CONTACT_LINES = [
  'contact',
  'eyes on {t}',
  'movement',
  'spotted {t}',
  'incoming {t}',
  'there {t} is',
  'target up',
  'found you {t}',
  'hostile in view',
  'company',
  'on my scope {t}',
  'eyes up',
  'thermal hit {t}',
  'ping {t}',
  'tango {t}',
  'contact {d}',
  'spotted {t} {d}',
  'movement {d}',
  'eyes {d}',
];

/** Hunt dropped - they broke LOS or died before the bot finished. */
export const LOST_LINES = [
  'lost them',
  'they slipped',
  'gone',
  'lost visual',
  'where did {t} go',
  'they ran',
  'went dark',
  'no visual',
  'they dusted me',
  'mirage',
  'skied out of view',
  'who was that',
  'lost them heading {d}',
];

/** Committed to chasing the beacon-marked flag carrier. */
export const THIEF_LINES = [
  'carrier marked',
  'on the carrier',
  'our flag is moving',
  'flag thief',
  'not letting {t} walk',
  'runner marked',
  'intercept the carrier',
  'flag is outbound',
  'chasing {t}',
  'bring our flag back',
  'carrier heading {d}',
  'thief {d} side',
];

/** Rising edge of fear - below FEAR_HP with no hero roll. */
export const FEAR_LINES = [
  'falling back',
  'too hot',
  'breaking off',
  'im hit bad',
  'need a medic',
  'im hurt',
  'bailing',
  'down to slivers',
  'plating held, barely',
  'taking evasive',
  'need heals',
  'im at {h}',
  'down to {h} hp',
];

/** Rising edge of a hero roll - low HP, last-stand mode instead. */
export const HERO_LINES = [
  'screw it',
  'all in',
  'last stand',
  'no retreat',
  'come get it',
  'holding this spot',
  'nothing left to lose',
  'one way or another',
  'send it',
  'not dying quiet',
];

/** Inbound shells detected - the dodge sense just fired. */
export const UNDERFIRE_LINES = [
  'taking fire',
  'who shot me',
  'im hit',
  'suppressed',
  'shots inbound',
  'getting shelled',
  'heads down',
  'shells coming in',
  'under mortar',
  'spamfusor inbound',
  'eat dirt',
];

/** Belt lob went out this step. */
export const BELT_LINES = [
  'frag out',
  'fire in the hole',
  'catch',
  'special delivery',
  'catch this',
  'present for you',
  'belt gift',
  'have a pine',
  'special of the day',
  'cooking this one',
];

/** Deploy claim went out - a builder's emplacement landed. */
export const DEPLOY_LINES = [
  'turret up',
  'deploying',
  'setting up shop',
  'fortifying',
  'hardware inbound',
  'pumping iron',
  'more guns up',
  'builder diff',
  'sprouting hardware',
  'housekeeping',
];

/** Long stretch with nothing seen - the quiet-match murmur. */
export const BORED_LINES = [
  'quiet out there',
  'where is everyone',
  'dead lobby',
  'anyone?',
  'crickets',
  'this map is huge',
  'just me and the wind',
  'ghost town',
  'echo echo echo',
  'is the server alive',
  'best lobby of 1999',
  'loading took longer than this',
  'someone wake the router',
  'rolling a d20 alone',
];

/** The bot's own flag play - grabbed the enemy flag. */
export const FLAG_GRAB_LINES = [
  'flag secured',
  'routing home',
  'got it, moving',
  'snatched',
  'im out',
  'e-grab!',          // high-speed touch-and-go - T2 vernacular
  'grab and gone',
  'no llama today',   // the slow-cap insult, worn proudly
  'scooped',
  'sanic\'d in',             // Ascend-era speed meme, era-adjacent
  'going home',
  'yoink',
  'coming through',
  'meet me at the stand',
  'this one is ours',
];

/** The bot capped. */
export const FLAG_CAP_LINES = [
  'capped',
  'delivery made',
  'one down',
  'that counts',
  'easy route',
  'CO watch',                 // cap-out/shutout - the stomp callout
  'shutout brewing',
  'cap out',
  'bank that',
  'count it',
  'route paid',
  'ding',
  'another one',
];

/** The bot returned a dropped flag by touch. */
export const FLAG_RETURN_LINES = [
  'saved it',
  'flag home',
  'not on my watch',
  'got it back',
  'denied',
  'recovered',
  'flag reset',
  'cleanup done',
  'flag walks home',
  'not today',
];

/** The bot died carrying - the fumbled-flag lament. */
export const FLAG_DROP_LINES = [
  'fumbled',
  'dropped it',
  'shit',
  'flag loose',
  'so close',
  'llama\'d it',
  'route diff',      // their route beat my route - capper honesty
  'HOF\'d',
  'inb4 return',
  'it slipped',
  'flag down flag down',
  'i had it',
  'cover the flag',
];

/** A teammate just said something - the low-effort acknowledgment that
 *  turns one bark into a two-bot beat. Era mix is deliberate: ~80%
 *  90s/00s (Quake/UT/CS-lobby + forum-speak), ~15% 10s, ~5% 20s - the
 *  chat should sound like the server time-traveled from 2002, with a
 *  couple of stragglers who never left Discord. */
export const REPLY_LINES = [
  // 90s/00s - IRC, GameSpy, clan servers, forum culture
  'lol',
  'rofl',
  'heh',
  'hehe',
  'word',
  'kk',
  'yup',
  'n1',
  'owned',
  'qft',          // "quoted for truth" - peak 00s forum
  'teh truth',    // deliberate 'teh' - same typo family as pwned
  'no u',
  'u2',
  'ditto',
  'yea',
  'damn right',
  // 10s - the "this." forum-to-Twitter bridge
  'this',
  'same',
  'truth',
  // 20s - one Discord-native straggler keeps it honest
  'real',
  // Forum-board culture - the reply is the point
  'seconded',
  'sauce?',
  'thread delivers',
];

/** Third death in a row - the tilt is audible now. */
export const TILT_LINES = [
  'again??',
  'ok who fed {k}',
  'this bot is rigged',
  'cant win with this team',
  'im being griefed',
  'cool cool cool',
  'report my team',
  'why do i even queue',
  'uninstalling',
  'i blame the spawns',
  'fkn hitreg',
  'warp city over here',
  'ff',                        // CS forfeit - the vote of surrender
  'voteban me pls',
  'votekick {k}',          // era lobby democracy
  'team diff',
  'stacked server',
];

/** Fist kill - a different flavor of humiliation than a frag. */
export const FIST_LINES = [
  'punched out {v}',
  'fisted {v}',
  'hands rated E',
  'talk to the fist {v}',
  'knuckle sandwich {v}',
  'put em up {v}',
  'melee diff',
  'gun? what gun {v}',
];

/** A human typed gg - bots close the loop. */
export const GG_LINES = [
  'gg',
  'gg wp',
  'gg all',
  'gg no re',
  'gg - same time tomorrow?',
];

// ---- Match-end pools - the horn beat: what a bot says depends on how
// its side finished, so the room's chatter reads the scoreboard too. ----

/** Won the match - the celebrate-and-gg mix a winning lobby sounds like. */
export const END_WIN_LINES = [
  'gg',
  'gg wp',
  'ggs',
  'ez',
  'good game',
  'wp team',
  'we did it',
  'gg ez',
  'too easy',
  'thats a wrap',
];
/** Lost the match - salt-and-respect mix; losing bots still say gg. */
export const END_LOSS_LINES = [
  'gg',
  'gg wp',
  'we had it',
  'close one',
  'shazbot',
  'unlucky',
  'gg anyway',
  'next map is ours',
  'rough one',
  'gg, rematch',
];
/** Margin of 1 - the down-to-the-wire read both sides share. */
export const END_CLOSE_LINES = [
  'gg',
  'gg wp',
  'down to the wire',
  'so close',
  'wp both teams',
  'what a finish',
  'heart attack game',
];
/** Tied at the horn - the rare nobody-won lobby. */
export const END_DRAW_LINES = [
  'gg all',
  'a tie??',
  'draw game',
  'shazbot of a finish',
  'nobody wins huh',
];

/** Won BY A POINT - winners of a squeaker trash-talk ironically; the
 *  respect lines stay in the mix so it lands as banter, not a script. */
export const END_WINCLOSE_LINES = [
  'easiest game of my life',
  'barely broke a sweat',
  'ez',
  'gg (sweating)',
  'almost had to try',
  'down to the wire',
  'what a finish',
  'wp both teams',
];
/** Match start - the gl-hf lobby opener. */
export const START_LINES = [
  'gl hf',
  'gl',
  'hf',
  'lets ski',
  'gl all',
  'ski fast die young',
  'game on',
  'gg in advance',
  'warmup over',
  'lets go',
];
