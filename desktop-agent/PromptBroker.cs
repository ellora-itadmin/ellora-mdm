using System.Runtime.InteropServices;

namespace ElloraMdmAgent;

/// <summary>
/// Starts helper processes inside signed-in users' sessions when the agent runs as a SYSTEM service
/// (which lives in Windows' session 0 and has no screen): the per-user usage tracker and on-screen
/// notices such as a pending restart.
///
/// The earlier "type the admin password on the laptop" box was removed (security audit #7): the
/// master password must never be typed into a device that may be in someone else's hands. Wipes are
/// confirmed in the dashboard instead.
/// </summary>
internal static class PromptBroker
{
    [DllImport("wtsapi32.dll", SetLastError = true)] private static extern bool WTSQueryUserToken(uint sessionId, out IntPtr token);
    [DllImport("userenv.dll", SetLastError = true)] private static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);
    [DllImport("userenv.dll", SetLastError = true)] private static extern bool DestroyEnvironmentBlock(IntPtr env);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessAsUser(IntPtr token, string? app, string cmdLine, IntPtr procAttr, IntPtr threadAttr,
        bool inheritHandles, uint flags, IntPtr env, string? cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb; public string? lpReserved; public string? lpDesktop; public string? lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;

    private static readonly object SharedExeLock = new();

    /// <summary>
    /// Copy of this build in ProgramData\ElloraMDM\bin, runnable (not writable) by standard users.
    /// The folder is locked down and the copy is compared by SHA-256 every time (security audit #9),
    /// so a file a user placed there can never be started by SYSTEM in someone's session.
    /// </summary>
    public static string SharedExe()
    {
        lock (SharedExeLock)
        {
            var shared = Path.Combine(UsageTracker.BinDir, $"ElloraMdmAgent-{AgentCore.AgentVersion}.exe");
            var self = Environment.ProcessPath!;
            if (Installer.IsElevated)
            {
                FolderSecurity.LockDown(UsageTracker.SharedDir, usersCanRead: true);
                FolderSecurity.PlaceTrustedCopy(self, shared, "ElloraMdmAgent-*.exe");
            }
            else
            {
                Directory.CreateDirectory(UsageTracker.BinDir);
                if (!File.Exists(shared) || FolderSecurity.Sha256Of(shared) != FolderSecurity.Sha256Of(self))
                    File.Copy(self, shared, overwrite: true);
            }
            return shared;
        }
    }

    /// <summary>(SYSTEM only) Starts a command line inside a signed-in user's session, as that user.</summary>
    public static bool LaunchInSession(int sessionId, string cmdLine)
    {
        if (!WTSQueryUserToken((uint)sessionId, out var token)) return false;
        try
        {
            CreateEnvironmentBlock(out var env, token, false);
            var si = new STARTUPINFO { cb = Marshal.SizeOf<STARTUPINFO>(), lpDesktop = "winsta0\\default" };
            var ok = CreateProcessAsUser(token, null, cmdLine, IntPtr.Zero, IntPtr.Zero, false, CREATE_UNICODE_ENVIRONMENT, env, null, ref si, out var pi);
            if (ok) { CloseHandle(pi.hThread); CloseHandle(pi.hProcess); }
            if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
            return ok;
        }
        finally { CloseHandle(token); }
    }

    /// <summary>
    /// (SYSTEM only) Makes sure every signed-in session has its usage tracker. A tracker that is
    /// already running there just exits (one per session), so this is safe to repeat.
    /// </summary>
    public static void EnsureTrackersInAllSessions()
    {
        try
        {
            var exe = SharedExe();
            foreach (var s in SessionLock.ListInteractiveSessions().Where(x => x.Active))
                LaunchInSession(s.Id, $"\"{exe}\" --track");
        }
        catch (Exception ex) { AgentCore.Log($"Starting usage trackers in user sessions failed: {ex.Message}"); }
    }

    /// <summary>
    /// Shows a short notice to everyone signed in (for example "this PC restarts in 5 minutes").
    /// Uses Windows' own msg.exe, so nothing is started from a user-writable location.
    /// </summary>
    public static void NotifyAllSessions(string text, int seconds)
    {
        try
        {
            var psi = new System.Diagnostics.ProcessStartInfo("msg.exe") { UseShellExecute = false, CreateNoWindow = true };
            foreach (var a in new[] { "*", $"/TIME:{seconds}", text }) psi.ArgumentList.Add(a);
            using var p = System.Diagnostics.Process.Start(psi);
            p?.WaitForExit(10_000);
        }
        catch (Exception ex) { AgentCore.Log($"Could not show the notice on screen: {ex.Message}"); }
    }
}
