#!/bin/sh
# run.sh - build and run the loader test with one command.
#
#   sh run.sh              build both binaries, create payload.bin if absent, run the test
#
# The payload is only generated when payload.bin is missing, so a payload you
# corrupt on purpose (see the failure demo) is not silently repaired.
set -eu

CC="${CC:-gcc}"
CFLAGS="${CFLAGS:--O2 -Wall -Wextra -std=c11 -D_GNU_SOURCE}"

cd "$(dirname "$0")"

echo "== build =="
$CC $CFLAGS -o gen_payload gen_payload.c
$CC $CFLAGS -o loader_test loader_test.c
echo "built: gen_payload loader_test"

if [ ! -f payload.bin ]; then
    echo "== payload =="
    ./gen_payload payload.bin
else
    echo "== payload == (payload.bin already present, left untouched)"
fi

echo "== run =="
set +e
./loader_test payload.bin
rc=$?
set -e
echo "== exit code: $rc =="
exit "$rc"
