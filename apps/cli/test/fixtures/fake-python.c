/*
 * Stands in for the bundled python\python.exe in platform.test.ts (Windows only).
 * "echo" prints its arguments and exits 301. Any other command starts a child that
 * inherits its output and directory, writes "<pid>|<child pid>|<directory>" to
 * <this program>.log in UTF-8, and hangs. Both end by themselves after a minute.
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <stdio.h>
#include <wchar.h>

int wmain(int argc, wchar_t **argv) {
  if (argc > 3 && wcscmp(argv[3], L"echo") == 0) {
    _setmode(_fileno(stdout), _O_U8TEXT);
    for (int i = 1; i < argc; i++) wprintf(L"%ls\n", argv[i]);
    return 301;
  }
  if (argc > 1 && wcscmp(argv[1], L"child") == 0) { Sleep(60000); return 0; }
  wchar_t self[1024], cwd[1024], command[1100], log[1100], partial[1100];
  if (!GetModuleFileNameW(NULL, self, 1024) || !GetCurrentDirectoryW(1024, cwd)) return 90;
  swprintf(command, 1100, L"\"%ls\" child", self);
  swprintf(log, 1100, L"%ls.log", self);
  swprintf(partial, 1100, L"%ls.partial", self);
  STARTUPINFOW startup = { .cb = sizeof(startup) };
  PROCESS_INFORMATION child;
  if (!CreateProcessW(self, command, NULL, NULL, TRUE, 0, NULL, NULL, &startup, &child)) return 91;
  /* Converted here: a UTF-8 text stream would start the file with a byte order mark. */
  wchar_t record[1100];
  char utf8[4400];
  swprintf(record, 1100, L"%lu|%lu|%ls", GetCurrentProcessId(), child.dwProcessId, cwd);
  int bytes = WideCharToMultiByte(CP_UTF8, 0, record, -1, utf8, sizeof(utf8), NULL, NULL);
  FILE *file = _wfopen(partial, L"wb");
  if (bytes == 0 || !file) return 92;
  fwrite(utf8, 1, (size_t)bytes - 1, file);
  fclose(file);
  /* Renamed into place, so a reader never sees half of it. */
  if (!MoveFileExW(partial, log, MOVEFILE_REPLACE_EXISTING)) return 93;
  Sleep(60000);
  return 0;
}
