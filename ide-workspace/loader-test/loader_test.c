/* loader_test.c - a minimal loader test: load a payload blob, verify it,
 * map it executable, hand off to its entry point and check what it returned.
 *
 * Stages (one labelled PASS/FAIL line each, printed as they happen):
 *   STAGE 1 READ      payload file opened, size checked, bytes read
 *   STAGE 2 HEADER    magic, version, entry offset and declared length valid
 *   STAGE 3 CHECKSUM  FNV-1a 32 of the code block matches the header
 *   STAGE 4 MAP       code copied into an executable mapping
 *   STAGE 5 HANDOFF   entry point called; its return value verified
 *
 * Exit codes: 0 pass, 2 read, 3 header, 4 checksum, 5 map, 6 handoff.
 *
 * Build: gcc -O2 -Wall -Wextra -o loader_test loader_test.c
 * Run:   ./loader_test [payload.bin]
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <errno.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#define HDR_SIZE 24u
#define MAX_CODE (64u * 1024u)
#define EXPECTED_RETURN 0x12345678ul

typedef long (*entry_fn)(void);

static const char *g_stage = "none";

static void stage_pass(const char *label, const char *detail)
{
    g_stage = label;
    printf("STAGE %-9s PASS  %s\n", label, detail);
    fflush(stdout);
}

static void stage_fail(const char *label, const char *detail)
{
    g_stage = label;
    printf("STAGE %-9s FAIL  %s\n", label, detail);
    printf("RESULT: FAIL - stage %s did not pass; no handoff performed\n", label);
    fflush(stdout);
}

static uint32_t rd32(const unsigned char *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static uint32_t fnv1a32(const unsigned char *p, size_t n)
{
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; i++) {
        h ^= (uint32_t)p[i];
        h *= 16777619u;
    }
    return h;
}

static int read_payload(const char *path, unsigned char **out, size_t *out_len)
{
    struct stat st;
    if (stat(path, &st) != 0) {
        char d[256];
        snprintf(d, sizeof d, "cannot stat '%s': %s", path, strerror(errno));
        stage_fail("READ", d);
        return 2;
    }
    if (!S_ISREG(st.st_mode)) {
        char d[256];
        snprintf(d, sizeof d, "'%s' is not a regular file", path);
        stage_fail("READ", d);
        return 2;
    }
    if (st.st_size < (off_t)HDR_SIZE || st.st_size > (off_t)(HDR_SIZE + MAX_CODE)) {
        char d[256];
        snprintf(d, sizeof d, "'%s' size %lld bytes outside allowed range %u..%u",
                 path, (long long)st.st_size, HDR_SIZE, HDR_SIZE + MAX_CODE);
        stage_fail("READ", d);
        return 2;
    }
    FILE *f = fopen(path, "rb");
    if (!f) {
        char d[256];
        snprintf(d, sizeof d, "cannot open '%s': %s", path, strerror(errno));
        stage_fail("READ", d);
        return 2;
    }
    size_t len = (size_t)st.st_size;
    unsigned char *buf = malloc(len);
    if (!buf) {
        fclose(f);
        stage_fail("READ", "out of memory allocating payload buffer");
        return 2;
    }
    size_t got = fread(buf, 1, len, f);
    int saved = errno;
    fclose(f);
    if (got != len) {
        char d[256];
        snprintf(d, sizeof d, "short read from '%s': got %zu of %zu bytes%s%s",
                 path, got, len, got < len ? ": " : "", got < len ? strerror(saved) : "");
        free(buf);
        stage_fail("READ", d);
        return 2;
    }
    {
        char d[256];
        snprintf(d, sizeof d, "read '%s' (%zu bytes)", path, len);
        stage_pass("READ", d);
    }
    *out = buf;
    *out_len = len;
    return 0;
}

static int check_header(const unsigned char *buf, size_t len,
                        uint32_t *code_len, uint32_t *entry_off,
                        uint32_t *declared_sum)
{
    if (memcmp(buf, "LDP1", 4) != 0) {
        char d[160];
        snprintf(d, sizeof d, "bad magic %02X %02X %02X %02X (expected 'LDP1')",
                 buf[0], buf[1], buf[2], buf[3]);
        stage_fail("HEADER", d);
        return 3;
    }
    uint32_t version = rd32(buf + 4);
    *code_len = rd32(buf + 8);
    *declared_sum = rd32(buf + 12);
    *entry_off = rd32(buf + 16);
    if (version != 1u) {
        char d[160];
        snprintf(d, sizeof d, "unsupported format version %u (expected 1)", version);
        stage_fail("HEADER", d);
        return 3;
    }
    if (*code_len == 0u || *code_len > MAX_CODE) {
        char d[160];
        snprintf(d, sizeof d, "declared code length %u outside 1..%u", *code_len, MAX_CODE);
        stage_fail("HEADER", d);
        return 3;
    }
    if ((size_t)HDR_SIZE + *code_len != len) {
        char d[192];
        snprintf(d, sizeof d, "declared %u code bytes + %u header = %zu != file size %zu (truncated or padded)",
                 *code_len, HDR_SIZE, (size_t)HDR_SIZE + *code_len, len);
        stage_fail("HEADER", d);
        return 3;
    }
    if (*entry_off >= *code_len) {
        char d[160];
        snprintf(d, sizeof d, "entry offset %u outside code block of %u bytes", *entry_off, *code_len);
        stage_fail("HEADER", d);
        return 3;
    }
    {
        char d[192];
        snprintf(d, sizeof d, "magic LDP1, version 1, code_len=%u, entry_off=%u, file layout consistent",
                 *code_len, *entry_off);
        stage_pass("HEADER", d);
    }
    return 0;
}

static int check_checksum(const unsigned char *code, uint32_t code_len, uint32_t declared_sum)
{
    uint32_t actual = fnv1a32(code, code_len);
    if (actual != declared_sum) {
        char d[192];
        snprintf(d, sizeof d, "FNV-1a mismatch: declared 0x%08X, computed 0x%08X over %u bytes",
                 declared_sum, actual, code_len);
        stage_fail("CHECKSUM", d);
        return 4;
    }
    {
        char d[192];
        snprintf(d, sizeof d, "FNV-1a 0x%08X matches header over %u code bytes", actual, code_len);
        stage_pass("CHECKSUM", d);
    }
    return 0;
}

static long map_and_run(const unsigned char *code, uint32_t code_len, uint32_t entry_off)
{
    long pagesize = sysconf(_SC_PAGESIZE);
    size_t span = ((size_t)code_len + (size_t)pagesize - 1) / (size_t)pagesize * (size_t)pagesize;

    void *map = mmap(NULL, span, PROT_READ | PROT_WRITE,
                     MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (map == MAP_FAILED) {
        char d[192];
        snprintf(d, sizeof d, "mmap of %zu bytes failed: %s", span, strerror(errno));
        stage_fail("MAP", d);
        return -5;
    }
    memcpy(map, code, code_len);
    if (mprotect(map, span, PROT_READ | PROT_EXEC) != 0) {
        char d[192];
        snprintf(d, sizeof d, "mprotect PROT_EXEC on %zu bytes failed: %s", span, strerror(errno));
        munmap(map, span);
        stage_fail("MAP", d);
        return -5;
    }
    {
        char d[224];
        snprintf(d, sizeof d, "%u bytes at %p copied and made executable (span %zu)",
                 code_len, map, span);
        stage_pass("MAP", d);
    }

    entry_fn fn = (entry_fn)(void *)((unsigned char *)map + entry_off);
    long got = fn();
    munmap(map, span);

    if ((unsigned long)got != EXPECTED_RETURN) {
        char d[224];
        snprintf(d, sizeof d, "entry at offset %u returned 0x%lX, expected 0x%lX",
                 entry_off, (unsigned long)got, EXPECTED_RETURN);
        stage_fail("HANDOFF", d);
        return -6;
    }
    {
        char d[224];
        snprintf(d, sizeof d, "entry at offset %u executed and returned 0x%lX",
                 entry_off, (unsigned long)got);
        stage_pass("HANDOFF", d);
    }
    return 0;
}

int main(int argc, char **argv)
{
    const char *path = (argc > 1) ? argv[1] : "payload.bin";
    unsigned char *buf = NULL;
    size_t len = 0;
    uint32_t code_len = 0, entry_off = 0, declared_sum = 0;
    int rc;

    printf("loader_test: payload '%s'\n", path);

    if ((rc = read_payload(path, &buf, &len)) != 0)
        return rc;
    if ((rc = check_header(buf, len, &code_len, &entry_off, &declared_sum)) != 0) {
        free(buf);
        return rc;
    }
    if ((rc = check_checksum(buf + HDR_SIZE, code_len, declared_sum)) != 0) {
        free(buf);
        return rc;
    }

    long run = map_and_run(buf + HDR_SIZE, code_len, entry_off);
    free(buf);
    if (run < 0)
        return (int)-run;

    printf("RESULT: PASS - loader verified the payload and handed off to its entry point\n");
    fflush(stdout);
    return 0;
}
