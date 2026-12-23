# The command arrives as data on stdin. Only the shell interprets it.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$request = $reader.ReadToEnd() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class ReleaseJob {
    [StructLayout(LayoutKind.Sequential)]
    struct Startup {
        public int size;
        public IntPtr reserved, desktop, title;
        public int x, y, width, height, columns, rows, fill, flags;
        public short show, reservedSize;
        public IntPtr reservedBytes, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Child {
        public IntPtr process, thread;
        public int pid, tid;
    }
    [DllImport("kernel32", SetLastError=true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job, int type, byte[] info, int size);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool QueryInformationJobObject(IntPtr job, int type, [Out] byte[] info, int size, IntPtr used);
    [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern bool CreateProcess(string app, StringBuilder line, IntPtr pa, IntPtr ta, bool inherit,
        int flags, IntPtr env, string cwd, ref Startup startup, out Child child);
    [DllImport("kernel32")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr handle, int ms);
    [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport("kernel32")] static extern bool TerminateJobObject(IntPtr job, int code);
    [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr process, int code);

    // This single-use supervisor owns the handles until exit. Closing the job also
    // stops its members if the outer watchdog has to end the supervisor.
    public static string Run(string command, int limit, long deadline, string ready) {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception();
        // JOBOBJECT_EXTENDED_LIMIT_INFORMATION.BasicLimitInformation.LimitFlags
        byte[] limits = new byte[IntPtr.Size == 8 ? 144 : 112];
        BitConverter.GetBytes(0x2000).CopyTo(limits, 16); // KILL_ON_JOB_CLOSE
        if (!SetInformationJobObject(job, 9, limits, limits.Length)) throw new Win32Exception();

        string shell = Environment.GetEnvironmentVariable("ComSpec") ?? "cmd.exe";
        string args = deadline == 0 ? "/d /s /c \"" + command + "\"" : command;
        var line = new StringBuilder("\"" + shell + "\" " + args);
        if (deadline != 0) return Probe(job, line, deadline, ready, limits);
        var child = Start(job, line);
        uint wait = WaitForSingleObject(child.process, limit);
        string result;
        if (wait == 0) {
            int code;
            if (!GetExitCodeProcess(child.process, out code)) return "unknown";
            if (code == 0) {
                // A successful launcher may leave a detached worker for the next command.
                Array.Clear(limits, 0, limits.Length);
                if (!SetInformationJobObject(job, 9, limits, limits.Length)) throw new Win32Exception();
                return "0";
            }
            result = code.ToString();
        } else if (wait == 258) {
            if (!TerminateJobObject(job, 1)) return "unresolved";
            result = "timeout";
        } else return "unknown";
        return Drain(job, result, 3000);
    }

    static Child Start(IntPtr job, StringBuilder line) {
        Startup start = new Startup { size = Marshal.SizeOf(typeof(Startup)), flags = 0x100,
            input = GetStdHandle(-10), output = GetStdHandle(-11), error = GetStdHandle(-12) };
        Child child;
        // CREATE_SUSPENDED prevents even the first descendant from escaping assignment.
        if (!CreateProcess(null, line, IntPtr.Zero, IntPtr.Zero, true, 0x08000004,
                           IntPtr.Zero, null, ref start, out child)) throw new Win32Exception();
        if (!AssignProcessToJobObject(job, child.process)) {
            var error = new Win32Exception();
            TerminateProcess(child.process, 1);
            throw error;
        }
        if (ResumeThread(child.thread) == uint.MaxValue) throw new Win32Exception();
        return child;
    }

    // Cover the gap between creating the suspended shell and assigning it to the inner job.
    static void Guard(byte[] limits) {
        IntPtr guard = CreateJobObject(IntPtr.Zero, null);
        if (guard == IntPtr.Zero || !SetInformationJobObject(guard, 9, limits, limits.Length)
            || !AssignProcessToJobObject(guard, Process.GetCurrentProcess().Handle)) throw new Win32Exception();
    }

    static int Remaining(long deadline) {
        return (int)Math.Max(0, deadline - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }

    // Keep the ownership decision executable with injected operations on Linux.
    static string Probe(IntPtr job, StringBuilder line, long deadline, string ready, byte[] limits) {
        Guard(limits);
        if (Remaining(deadline) <= 250) return "timeout";
        var child = Start(job, line);
        var wait = WaitForProbe(child.process, Math.Max(0, Remaining(deadline) - 250), ready);
        if (wait == 0) {
            var status = ExitStatus(child.process);
            if (status == "0" || status == "unknown") return status;
            return Drain(job, status, Remaining(deadline));
        }
        if (wait != 258) return "unknown";
        if (!TerminateJobObject(job, 1)) return "unresolved";
        return Drain(job, "timeout", Remaining(deadline));
    }

    static string ExitStatus(IntPtr process) {
        int code;
        return GetExitCodeProcess(process, out code) ? code.ToString() : "unknown";
    }

    static uint WaitForProbe(IntPtr process, int limit, string ready) {
        // The isolated doctor fixture signals when the real worker is ready to time out.
        if (!String.IsNullOrEmpty(ready)) {
            var startup = Stopwatch.StartNew();
            while (startup.ElapsedMilliseconds < limit && !System.IO.File.Exists(ready)) {
                uint state = WaitForSingleObject(process, 10);
                if (state != 258) return state;
            }
            limit = 0;
        }
        return WaitForSingleObject(process, limit);
    }

    static string Drain(IntPtr job, string result, int limit) {
        var timer = Stopwatch.StartNew();
        byte[] accounting = new byte[48]; // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
        while (timer.ElapsedMilliseconds < limit) {
            if (!QueryInformationJobObject(job, 1, accounting, accounting.Length, IntPtr.Zero)) break;
            if (BitConverter.ToUInt32(accounting, 40) == 0) return result;
            Thread.Sleep(10);
        }
        return result == "timeout" ? "unresolved" : result + ":unresolved";
    }
}
'@
if ($request.deadline) {
    $result = [ReleaseJob]::Run(($request.args -join ' '), 0, $request.deadline, $request.ready)
    if ($result -eq '0') { exit 0 }
    # The time ran out, whether or not the job was seen to end; cli-origin.mjs reads this code.
    if ($result -in 'timeout', 'unresolved') { exit 124 }
    exit 1
}
$result = [ReleaseJob]::Run($request.command, $request.limit, 0, $null)
[IO.File]::WriteAllText($request.result, $result)
