#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdatomic.h>
#include <stdio.h>
#include <unistd.h>

static ssize_t (*next_write)(int, const void *, size_t);
static ssize_t (*next_pwrite)(int, const void *, size_t, off_t);
static atomic_ullong calls, accepted, maximum;

__attribute__((constructor)) static void init(void) {
    next_write = dlsym(RTLD_NEXT, "write");
    next_pwrite = dlsym(RTLD_NEXT, "pwrite");
    if (!next_write || !next_pwrite) _exit(127);
}

static void record(int fd, size_t requested, ssize_t written) {
    if (fd != STDOUT_FILENO) return;
    atomic_fetch_add_explicit(&calls, 1, memory_order_relaxed);
    if (written > 0) atomic_fetch_add_explicit(&accepted, written, memory_order_relaxed);
    unsigned long long previous = atomic_load_explicit(&maximum, memory_order_relaxed);
    while (previous < requested && !atomic_compare_exchange_weak_explicit(
        &maximum, &previous, requested, memory_order_relaxed, memory_order_relaxed)) { }
}

ssize_t write(int fd, const void *buffer, size_t size) {
    ssize_t count = next_write(fd, buffer, size);
    record(fd, size, count);
    return count;
}

ssize_t pwrite(int fd, const void *buffer, size_t size, off_t offset) {
    ssize_t count = next_pwrite(fd, buffer, size, offset);
    record(fd, size, count);
    return count;
}

__attribute__((destructor)) static void report(void) {
    fprintf(stderr, "stdout writes=%llu bytes=%llu max=%llu\n", atomic_load(&calls),
        atomic_load(&accepted), atomic_load(&maximum));
}
