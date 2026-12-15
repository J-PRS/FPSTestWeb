#!/usr/bin/env python3
"""Drain check for deploy_server.sh: count humans worth waiting for.

Reads one metrics JSON per line (one per worker) on stdin. Prints the
number of human players NOT in the skip list (env SKIPN, comma-separated
nicks) - the deployer testing their own build doesn't gate the restart.
Falls back to the raw humans count for any worker whose metrics predate
the humanNames field, so a stranger is never skipped by an old build.
"""
import json
import os
import sys

skip = {x for x in os.environ.get('SKIPN', '').split(',') if x}
# Harness squads are disposable measurement clients, never a match worth
# delaying a deploy for. They carry canonical visible names so operators
# can recognize them in the room list too.
skip_prefixes = ('BOTLAB-', 'NETBOT-')
def deployment_blocking(n):
    return n not in skip and not n.startswith(skip_prefixes)

total = 0
for line in sys.stdin:
    if not line.strip():
        continue
    try:
        j = json.loads(line)
    except json.JSONDecodeError:
        continue
    rooms = j.get('rooms')
    if not isinstance(rooms, list) or any('humanNames' not in r for r in rooms):
        total += j.get('humans', 0)
    else:
        total += sum(1 for r in rooms for n in r['humanNames'] if deployment_blocking(n))
print(total)
