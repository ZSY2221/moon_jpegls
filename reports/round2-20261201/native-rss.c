// Run the measured CLI with inherited pipes and report its Linux peak RSS.
#define _GNU_SOURCE
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "usage: native-rss COMMAND [ARG ...]\n");
        return 2;
    }

    struct timespec start;
    struct timespec end;
    if (clock_gettime(CLOCK_MONOTONIC, &start) != 0) {
        perror("clock_gettime");
        return 125;
    }
    const pid_t launcher = getpid();
    const pid_t child = fork();
    if (child < 0) {
        perror("fork");
        return 125;
    }
    if (child == 0) {
        // If the outer driver times out and kills the launcher, stop the CLI too.
        if (prctl(PR_SET_PDEATHSIG, SIGKILL) != 0) {
            perror("prctl");
            _exit(125);
        }
        if (getppid() != launcher) {
            _exit(125);
        }
        execvp(argv[1], argv + 1);
        perror(argv[1]);
        _exit(127);
    }

    struct rusage usage;
    int status;
    pid_t waited;
    do {
        waited = wait4(child, &status, 0, &usage);
    } while (waited < 0 && errno == EINTR);
    if (waited < 0) {
        perror("wait4");
        return 125;
    }
    if (clock_gettime(CLOCK_MONOTONIC, &end) != 0) {
        perror("clock_gettime");
        return 125;
    }
    const long long elapsed_ns = (end.tv_sec - start.tv_sec) * 1000000000LL
        + end.tv_nsec - start.tv_nsec;
    fprintf(stderr, "\nMOONJLS_BENCH_RESOURCE %lld %ld\n", elapsed_ns, usage.ru_maxrss);
    return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}
