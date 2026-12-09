// server-console 専用の起動用プログラム。アプリ（ServerConsoleLauncher.app）の中に入れて使う。
// session-manager の launcher/launcher.c と同じ作り（写し）。アプリを分けるのは、許可をアプリごとに分けるため。
//
// なぜ要るか：LaunchAgent が node を直接動かすと、macOS の画面収録の許可が「node」に記録され、
// launchd から動くほかの node のプログラム（とその子プロセス）も画面を撮れるようになる。
// このプログラムを通して node を子プロセスとして起動すると、許可の持ち主がこのアプリになる（はず。docs/design.md）。
//
// 使い方：ServerConsoleLauncher <プログラム> [引数...]
// <プログラム> を同じ環境変数で起動し、終わるのを待って、同じ終了コードで終わる。
// SIGTERM・SIGINT・SIGHUP を受けたら、子プロセスに送る（launchd が止めるとき用）。
#include <errno.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static volatile sig_atomic_t child_pid = 0;

static void forward(int sig) {
  if (child_pid > 0) kill((pid_t)child_pid, sig);
}

int main(int argc, char *argv[]) {
  if (argc < 2) {
    fprintf(stderr, "使い方：%s <プログラム> [引数...]\n", argv[0]);
    return 64;
  }

  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = forward;
  sigemptyset(&sa.sa_mask);
  sigaction(SIGTERM, &sa, NULL);
  sigaction(SIGINT, &sa, NULL);
  sigaction(SIGHUP, &sa, NULL);

  pid_t pid;
  int rc = posix_spawn(&pid, argv[1], NULL, NULL, &argv[1], environ);
  if (rc != 0) {
    fprintf(stderr, "%s を起動できなかった：%s\n", argv[1], strerror(rc));
    return 127;
  }
  child_pid = pid;

  int status;
  for (;;) {
    if (waitpid(pid, &status, 0) == pid) break;
    if (errno != EINTR) {
      perror("waitpid");
      return 1;
    }
  }
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
  return 1;
}
