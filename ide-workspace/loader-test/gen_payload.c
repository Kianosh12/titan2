/* gen_payload.c - writes the payload blob that loader_test.c loads.
 *
 * Payload layout (little endian), all fields 32-bit except the 4-byte magic:
 *   offset 0  : magic      "LDP1"
 *   offset 4  : version    1
 *   offset 8  : code_len   number of following code bytes
 *   offset 12 : checksum   FNV-1a 32 over the code bytes
 *   offset 16 : entry_off  entry point offset inside the code block
 *   offset 20 : reserved   0
 *   offset 24 : code bytes (x86-64 machine code)
 *
 * Build: gcc -O2 -o gen_payload gen_payload.c
 * Use:   ./gen_payload payload.bin
 */
#include <stdio.h>
#include <stdint.h>

/* x86-64 machine code, position independent, ABI-clean leaf function:
 *   mov rax, 0x1234     48 C7 C0 34 12 00 00
 *   shl rax, 16         48 C1 E0 10
 *   add rax, 0x5678     48 05 78 56 00 00
 *   ret                 C3
 * Returns 0x12345678 in rax. The value is computed, not loaded whole,
 * so a successful handoff proves the bytes really executed.
 */
static const unsigned char CODE[] = {
    0x48, 0xC7, 0xC0, 0x34, 0x12, 0x00, 0x00,
    0x48, 0xC1, 0xE0, 0x10,
    0x48, 0x05, 0x78, 0x56, 0x00, 0x00,
    0xC3
};

static uint32_t fnv1a32(const unsigned char *p, size_t n)
{
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; i++) {
        h ^= (uint32_t)p[i];
        h *= 16777619u;
    }
    return h;
}

static void put32(unsigned char *dst, uint32_t v)
{
    dst[0] = (unsigned char)(v & 0xFF);
    dst[1] = (unsigned char)((v >> 8) & 0xFF);
    dst[2] = (unsigned char)((v >> 16) & 0xFF);
    dst[3] = (unsigned char)((v >> 24) & 0xFF);
}

int main(int argc, char **argv)
{
    const char *path = (argc > 1) ? argv[1] : "payload.bin";
    const size_t code_len = sizeof(CODE);
    unsigned char buf[24 + sizeof(CODE)];

    buf[0] = 'L';
    buf[1] = 'D';
    buf[2] = 'P';
    buf[3] = '1';
    put32(buf + 4, 1u);
    put32(buf + 8, (uint32_t)code_len);
    put32(buf + 12, fnv1a32(CODE, code_len));
    put32(buf + 16, 0u);
    put32(buf + 20, 0u);
    for (size_t i = 0; i < code_len; i++)
        buf[24 + i] = CODE[i];

    FILE *f = fopen(path, "wb");
    if (!f) {
        fprintf(stderr, "gen_payload: cannot open %s for writing\n", path);
        return 1;
    }
    size_t wrote = fwrite(buf, 1, sizeof(buf), f);
    if (fclose(f) != 0 || wrote != sizeof(buf)) {
        fprintf(stderr, "gen_payload: short write to %s\n", path);
        return 1;
    }
    printf("gen_payload: wrote %s (%zu bytes, code_len=%zu, checksum=0x%08X)\n",
           path, sizeof(buf), code_len, fnv1a32(CODE, code_len));
    return 0;
}
