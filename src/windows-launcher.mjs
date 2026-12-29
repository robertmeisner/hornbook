// DH-3063: the program Archon starts as Codex on Windows. Archon starts CODEX_BIN_PATH without a shell, which rules out a
// .cmd file, and drops NODE_OPTIONS, which rules out node.exe with a preload. So a small program is compiled once with the
// C# compiler of the .NET Framework, a part of Windows. It starts the given command with its own arguments appended as
// they were written and its own standard streams, and exits with that command's status. Node built-ins only.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './util.mjs';

const CHECK = '--hb-launcher-check';
// A JSON string without letters outside ASCII is a C# string too.
const text = (s) => JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// The job ends the started process when this program is killed, as Node's own does for its children: only that process
// is in it (0x3000, kill on close and silent breakaway), so what a step leaves running on purpose stays.
const source = (words, bun) => `using System;
using System.Runtime.InteropServices;
static class Launcher {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Startup { public int size; public string reserved, desktop, title; public int x, y, w, h, cols, rows, fill, flags; public short show, reserved2; public IntPtr reserved3, stdin, stdout, stderr; }
  [StructLayout(LayoutKind.Sequential)]
  struct Started { public IntPtr process, thread; public int pid, tid; }
  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, System.Text.StringBuilder line, IntPtr a, IntPtr b, bool inherit, int flags, IntPtr env, string dir, ref Startup s, out Started p);
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32")] static extern bool SetHandleInformation(IntPtr h, int mask, int flags);
  [DllImport("kernel32")] static extern IntPtr CreateJobObjectW(IntPtr a, IntPtr name);
  [DllImport("kernel32")] static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr info, int size);
  [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32")] static extern int ResumeThread(IntPtr thread);
  [DllImport("kernel32")] static extern int WaitForSingleObject(IntPtr h, int ms);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out int code);
  static IntPtr Std(int n) { IntPtr h = GetStdHandle(n); SetHandleInformation(h, 1, 1); return h; }
  static int Main(string[] args) {
    if (args.Length == 1 && args[0] == ${text(CHECK)}) return 0;
    string own = Environment.CommandLine;
    int end = own.StartsWith("\\"") ? own.IndexOf('"', 1) + 1 : own.IndexOfAny(new[] { ' ', '\\t' });
    string rest = end > 0 ? own.Substring(end) : "";
    ${bun ? `Environment.SetEnvironmentVariable("BUN_BE_BUN", ${bun === 'set' ? '"1"' : 'null'});` : ''}
    Startup s = new Startup();
    s.size = Marshal.SizeOf(s); s.flags = 0x100; s.stdin = Std(-10); s.stdout = Std(-11); s.stderr = Std(-12);
    Started p;
    if (!CreateProcessW(${text(words[0])}, new System.Text.StringBuilder(${text(words.map((w) => `"${w}"`).join(' '))} + rest), IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, null, ref s, out p)) {
      Console.Error.WriteLine("hb: the Codex launcher cannot start hb (Windows error " + Marshal.GetLastWin32Error() + ")");
      return 127;
    }
    int size = IntPtr.Size == 8 ? 144 : 112;
    IntPtr limits = Marshal.AllocHGlobal(size), job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    Marshal.Copy(new byte[size], 0, limits, size);
    Marshal.WriteInt32(limits, 16, 0x3000);
    SetInformationJobObject(job, 9, limits, size);
    AssignProcessToJobObject(job, p.process);
    ResumeThread(p.thread);
    WaitForSingleObject(p.process, -1);
    int code;
    GetExitCodeProcess(p.process, out code);
    return code;
  }
}
`;

function compile(code, exe) {
  const from = `${exe}.cs`;
  const framework = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET');
  const csc = ['Framework64', 'Framework'].map((f) => path.join(framework, f, 'v4.0.30319', 'csc.exe')).find((f) => fs.existsSync(f));
  if (!csc) throw new Error('the C# compiler of the .NET Framework is missing');
  const run = (file, args) => {
    const r = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    if (r.error || r.status !== 0) throw new Error(`${path.basename(file)}: ${r.error?.code ?? `exit status ${r.status}`}`);
  };
  fs.writeFileSync(from, code);
  try {
    run(csc, ['/nologo', '/target:exe', '/optimize+', `/out:${exe}`, from]);
    run(exe, [CHECK]); // a rule that blocks unknown programs shows here, before a step needs it
  } finally { fs.rmSync(from, { force: true }); }
}

// The launcher in `dir` for the command `words`, made when it is not there yet. `bun` is hb's own BUN_BE_BUN switch.
export function windowsLauncher(dir, words, { bun, build = compile } = {}) {
  const code = source(words, bun);
  const exe = path.join(dir, `hb-agent-codex-${sha256(code).slice(0, 12)}.exe`);
  if (fs.existsSync(exe)) return exe;
  const tmp = path.join(dir, `launcher-${process.pid}.exe`);
  try {
    build(code, tmp);
    // Another launch may have put the same program there meanwhile, and a running one cannot be replaced.
    try { fs.renameSync(tmp, exe); } catch (e) { if (!fs.existsSync(exe)) throw e; }
  } finally { fs.rmSync(tmp, { force: true }); }
  return exe;
}
