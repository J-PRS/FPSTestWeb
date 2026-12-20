#!/usr/bin/env node
// Append one entry to an append-only ledger (changelog.txt,
// .agents/memory/*.md). The ONLY blessed write path for those files:
// open('a') never reads existing content, so a stale buffer cannot
// clobber lines other agents appended - the failure mode that ate 42
// changelog entries + 25 decision lines in the 03905e89 sweep.
//
// usage: node _tools/logline.mjs <ledger> "<entry text>"
//    or: printf '%s\n' "<entry>" | node _tools/logline.mjs <ledger> -
//
// Entries are one line each (changelog convention: 'YYYY-MM-DD - ...').
// ASCII-only per the repo typography rule; a leading date is the
// caller's job. Exits nonzero on empty/non-ASCII input or a missing
// trailing newline it cannot fix.

import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const [ledger, ...rest] = process.argv.slice(2);
if (!ledger || rest.length === 0) {
  console.error('usage: node _tools/logline.mjs <ledger> "<entry>" | - (stdin)');
  process.exit(2);
}

let text;
if (rest[0] === '-') {
  text = readFileSync(0, 'utf8');
} else {
  text = rest.join(' ');
}
text = text.replace(/\s+$/, '');
if (text === '') {console.error('logline: empty entry refused'); process.exit(1);}
if (/[\u0080-\uFFFF]/.test(text)) {
  console.error('logline: non-ASCII refused (repo typography rule)');
  process.exit(1);
}
if (!existsSync(ledger)) {console.error(`logline: ${ledger} does not exist`); process.exit(1);}

// A ledger that doesn't end in \n would glue the entry onto the last
// line - repair the terminator rather than refuse (append mode can't
// rewrite, but the missing newline is the file's own defect).
const tail = readFileSync(ledger);
const needsNl = tail.length > 0 && tail[tail.length - 1] !== 0x0a;
appendFileSync(ledger, (needsNl ? '\n' : '') + text + '\n');
console.log(`logline: appended to ${ledger}`);
