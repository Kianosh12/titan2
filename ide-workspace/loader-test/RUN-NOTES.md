# Loader test — commands and observed exit codes

Interpretation chosen: a **userland blob loader** (not a boot sector). No `nasm` or
`qemu-system-x86_64` exists in this workspace, so a boot-sector test could not be
executed here; the loader below performs a real load → verify → executable-map →
handoff sequence against x86-64 machine code in its own address space.

Files (workspace `loader-test/`):

| file | role |
|---|---|
| `loader_test.c` | the loader test: 5 stages, one PASS/FAIL line each, exit code per failure |
| `gen_payload.c` | payload generator, writes the `payload.bin` blob |
| `payload.bin` | 42-byte payload asset (24-byte header + 18 bytes of x86-64 code) |
| `payload.good.bin` | pristine copy used to restore after the failure demos |
| `run.sh` | builds both programs, creates `payload.bin` if absent, runs the test |

## The single documented command

```sh
cd loader-test && sh run.sh
```

Observed (intact payload):

```
== build ==
built: gen_payload loader_test
== payload == (payload.bin already present, left untouched)
== run ==
loader_test: payload 'payload.bin'
STAGE READ      PASS  read 'payload.bin' (42 bytes)
STAGE HEADER    PASS  magic LDP1, version 1, code_len=18, entry_off=0, file layout consistent
STAGE CHECKSUM  PASS  FNV-1a 0x3B4124DD matches header over 18 code bytes
STAGE MAP       PASS  18 bytes at 0x7f71a935b000 copied and made executable (span 4096)
STAGE HANDOFF   PASS  entry at offset 0 executed and returned 0x12345678
RESULT: PASS - loader verified the payload and handed off to its entry point
== exit code: 0 ==
```

Exit code **0**. The mmap address varies per run (ASLR); the five verdicts do not.

## Failure demonstrations (broken payload)

Always restore from `payload.good.bin` afterwards.

**A. one byte flipped inside the code block → CHECKSUM stage**

```sh
cp payload.good.bin payload.bin
printf '\xFF' | dd of=payload.bin bs=1 seek=30 count=1 conv=notrunc
./loader_test payload.bin; echo "exit code: $?"
```

```
STAGE READ      PASS  read 'payload.bin' (42 bytes)
STAGE HEADER    PASS  magic LDP1, version 1, code_len=18, entry_off=0, file layout consistent
STAGE CHECKSUM  FAIL  FNV-1a mismatch: declared 0x3B4124DD, computed 0x49A5785E over 18 bytes
RESULT: FAIL - stage CHECKSUM did not pass; no handoff performed
exit code: 4
```

**B. payload truncated to 30 bytes → HEADER stage**

```sh
cp payload.good.bin payload.bin
truncate -s 30 payload.bin
./loader_test payload.bin; echo "exit code: $?"
```

```
STAGE READ      PASS  read 'payload.bin' (30 bytes)
STAGE HEADER    FAIL  declared 18 code bytes + 24 header = 42 != file size 30 (truncated or padded)
RESULT: FAIL - stage HEADER did not pass; no handoff performed
exit code: 3
```

**C. payload removed → READ stage**

```sh
mv payload.bin payload.absent.bin
./loader_test payload.bin; echo "exit code: $?"
mv payload.absent.bin payload.bin
```

```
STAGE READ      FAIL  cannot stat 'payload.bin': No such file or directory
RESULT: FAIL - stage READ did not pass; no handoff performed
exit code: 2
```

No failing run prints a `RESULT: PASS` line: that string is emitted on exactly one
path in `loader_test.c` (line 262), after all five stages pass.

**Restore:**

```sh
cp payload.good.bin payload.bin && sh run.sh   # exit code 0 again
```

## Exit codes

| code | meaning |
|---|---|
| 0 | all five stages passed and the payload entry point returned the expected value |
| 2 | STAGE READ — payload missing, unreadable, wrong type or implausible size |
| 3 | STAGE HEADER — magic/version/entry offset/length disagree with the file |
| 4 | STAGE CHECKSUM — FNV-1a 32 over the code block does not match the header |
| 5 | STAGE MAP — `mmap`/`mprotect` failed |
| 6 | STAGE HANDOFF — entry point ran but returned an unexpected value |

## Verification status

Toolchain used for the observed runs: gcc 12.2.0 (Debian 12.2.0-14+deb12u1) on x86-64 Linux.

Every exit code in this file was observed in a real execution of the built binaries; nothing here
is estimated. The build is warning-free under `-Wall -Wextra`, and two consecutive `sh run.sh`
runs produced identical stage verdicts (only the ASLR mmap address differs).

## Scope honesty

The handoff executed 18 bytes of machine code inside this process's address space
via `mmap` + `mprotect(PROT_EXEC)`. It is **not** a bootloader: no firmware, no real
mode, no A20, no protected-mode bring-up, no interrupt-driven disk read, and no real
hardware was involved. Evidence is x86-64 Linux userspace only.
