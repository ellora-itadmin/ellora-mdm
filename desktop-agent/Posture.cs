using System.Management;
using System.Runtime.InteropServices;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace ElloraMdmAgent;

/// <summary>
/// Reads the laptop's security settings for the compliance engine on the server (security audit #13):
/// BitLocker, Windows Firewall, Microsoft Defender, screen-lock timeout and local accounts with a blank
/// password. Read-only: nothing is changed on the device. Any value Windows will not give us is sent as
/// null ("unknown") rather than guessed.
/// </summary>
public static class Posture
{
    public class Report
    {
        [JsonPropertyName("bitlocker")] public BitLockerInfo? BitLocker { get; set; }
        [JsonPropertyName("firewall")] public FirewallInfo? Firewall { get; set; }
        [JsonPropertyName("defender")] public DefenderInfo? Defender { get; set; }
        [JsonPropertyName("screen_lock")] public ScreenLockInfo ScreenLock { get; set; } = new();
        [JsonPropertyName("blank_password_accounts")] public List<string>? BlankPasswordAccounts { get; set; }
        [JsonPropertyName("os_build")] public string? OsBuild { get; set; }
    }
    public class BitLockerInfo { [JsonPropertyName("system_drive")] public string? SystemDrive { get; set; } [JsonPropertyName("protected")] public bool? Protected { get; set; } }
    public class FirewallInfo { [JsonPropertyName("domain")] public bool? Domain { get; set; } [JsonPropertyName("private")] public bool? Private { get; set; } [JsonPropertyName("public")] public bool? Public { get; set; } }
    public class DefenderInfo { [JsonPropertyName("antivirus_enabled")] public bool? AntivirusEnabled { get; set; } [JsonPropertyName("realtime_enabled")] public bool? RealtimeEnabled { get; set; } [JsonPropertyName("signature_age_days")] public int? SignatureAgeDays { get; set; } }
    public class ScreenLockInfo { [JsonPropertyName("inactivity_timeout_secs")] public int? InactivityTimeoutSecs { get; set; } }

    private static Report? _cached;
    private static DateTime _cachedAt = DateTime.MinValue;
    private static List<string>? _blankCache;
    private static DateTime _blankAt = DateTime.MinValue;
    private static int _refreshing;

    /// <summary>Last collected report (refreshed in the background every 15 minutes; never blocks a check-in).</summary>
    public static Report? Current()
    {
        if (DateTime.UtcNow - _cachedAt > TimeSpan.FromMinutes(15) && Interlocked.Exchange(ref _refreshing, 1) == 0)
        {
            _ = Task.Run(() =>
            {
                try { _cached = Collect(); _cachedAt = DateTime.UtcNow; }
                catch (Exception ex) { AgentCore.Log($"Security posture collection failed: {ex.Message}"); _cachedAt = DateTime.UtcNow; }
                finally { Interlocked.Exchange(ref _refreshing, 0); }
            });
        }
        return _cached;
    }

    public static Report Collect() => new()
    {
        BitLocker = ReadBitLocker(),
        Firewall = ReadFirewall(),
        Defender = ReadDefender(),
        ScreenLock = new ScreenLockInfo { InactivityTimeoutSecs = ReadLockTimeout() },
        BlankPasswordAccounts = ReadBlankPasswordAccounts(),
        OsBuild = ReadOsBuild()
    };

    private static string SystemDrive => (Environment.GetEnvironmentVariable("SystemDrive") ?? "C:").TrimEnd('\\');

    private static BitLockerInfo ReadBitLocker()
    {
        var info = new BitLockerInfo { SystemDrive = SystemDrive };
        try
        {
            var scope = new ManagementScope(@"root\cimv2\Security\MicrosoftVolumeEncryption");
            using var s = new ManagementObjectSearcher(scope, new ObjectQuery($"SELECT ProtectionStatus FROM Win32_EncryptableVolume WHERE DriveLetter = '{SystemDrive}'"));
            foreach (ManagementObject v in s.Get())
            {
                // 0 = protection off, 1 = on, 2 = unknown (locked)
                var st = Convert.ToInt32(v["ProtectionStatus"]);
                info.Protected = st == 1 ? true : st == 0 ? false : null;
            }
        }
        catch (Exception ex) { AgentCore.Log($"BitLocker status not readable: {ex.Message}"); }
        return info;
    }

    // Group policy wins over the local setting, as in Windows itself.
    private static bool? FirewallProfile(string policyName, string localName)
    {
        try
        {
            using var pol = Registry.LocalMachine.OpenSubKey($@"SOFTWARE\Policies\Microsoft\WindowsFirewall\{policyName}");
            if (pol?.GetValue("EnableFirewall") is int p) return p != 0;
            using var loc = Registry.LocalMachine.OpenSubKey($@"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\{localName}");
            if (loc?.GetValue("EnableFirewall") is int l) return l != 0;
        }
        catch { }
        return null;
    }

    private static FirewallInfo ReadFirewall() => new()
    {
        Domain = FirewallProfile("DomainProfile", "DomainProfile"),
        Private = FirewallProfile("PrivateProfile", "StandardProfile"),
        Public = FirewallProfile("PublicProfile", "PublicProfile")
    };

    private static DefenderInfo? ReadDefender()
    {
        try
        {
            var scope = new ManagementScope(@"root\Microsoft\Windows\Defender");
            using var s = new ManagementObjectSearcher(scope, new ObjectQuery("SELECT AMRunningMode, AntivirusEnabled, RealTimeProtectionEnabled, AntivirusSignatureAge FROM MSFT_MpComputerStatus"));
            foreach (ManagementObject o in s.Get())
            {
                // With another antivirus installed Defender runs passive: report nothing rather than "off".
                var mode = o["AMRunningMode"]?.ToString();
                if (mode != null && !mode.Equals("Normal", StringComparison.OrdinalIgnoreCase)) return null;
                return new DefenderInfo
                {
                    AntivirusEnabled = o["AntivirusEnabled"] as bool?,
                    RealtimeEnabled = o["RealTimeProtectionEnabled"] as bool?,
                    SignatureAgeDays = o["AntivirusSignatureAge"] is null ? null : Convert.ToInt32(o["AntivirusSignatureAge"])
                };
            }
        }
        catch (Exception ex) { AgentCore.Log($"Defender status not readable: {ex.Message}"); }
        return null;
    }

    /// <summary>
    /// Idle time after which the screen locks. The machine-wide "interactive logon: machine inactivity
    /// limit" wins; otherwise the weakest password-protected screen saver among signed-in users.
    /// </summary>
    private static int? ReadLockTimeout()
    {
        try
        {
            using var sys = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System");
            if (sys?.GetValue("InactivityTimeoutSecs") is int machine && machine > 0) return machine;

            int? weakest = null;
            bool anyUser = false;
            foreach (var sid in Registry.Users.GetSubKeyNames().Where(n => n.StartsWith("S-1-5-21-") && !n.EndsWith("_Classes")))
            {
                anyUser = true;
                int? secs = null;
                foreach (var path in new[] { $@"{sid}\Software\Policies\Microsoft\Windows\Control Panel\Desktop", $@"{sid}\Control Panel\Desktop" })
                {
                    using var k = Registry.Users.OpenSubKey(path);
                    if (k == null) continue;
                    var active = k.GetValue("ScreenSaveActive")?.ToString();
                    var secure = k.GetValue("ScreenSaverIsSecure")?.ToString();
                    var timeout = k.GetValue("ScreenSaveTimeOut")?.ToString();
                    if (active == null && secure == null && timeout == null) continue;
                    secs = active == "1" && secure == "1" && int.TryParse(timeout, out var t) && t > 0 ? t : 0;
                    break; // policy key found first wins
                }
                if (secs is null or 0) return 0; // at least one signed-in user has no screen lock
                weakest = weakest == null ? secs : Math.Max(weakest.Value, secs.Value);
            }
            return anyUser ? weakest : null;
        }
        catch { return null; }
    }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool LogonUser(string user, string domain, string password, int logonType, int provider, out IntPtr token);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr h);
    private const int LOGON32_LOGON_NETWORK = 3;
    private const int ERROR_ACCOUNT_RESTRICTION = 1327;

    /// <summary>
    /// Enabled local accounts whose password is empty. Windows refuses blank-password network
    /// sign-ins with "account restriction" (1327) instead of "wrong password", which tells the two apart
    /// without knowing any password. Checked every 6 hours (one attempt per account).
    /// </summary>
    private static List<string>? ReadBlankPasswordAccounts()
    {
        if (_blankCache != null && DateTime.UtcNow - _blankAt < TimeSpan.FromHours(6)) return _blankCache;
        if (!Installer.IsElevated) return null;
        try
        {
            var blank = new List<string>();
            using var s = new ManagementObjectSearcher("SELECT Name, Disabled FROM Win32_UserAccount WHERE LocalAccount = True");
            foreach (var o in s.Get())
            {
                var name = o["Name"]?.ToString();
                if (string.IsNullOrEmpty(name) || o["Disabled"] is true) continue;
                if (name is "DefaultAccount" or "Guest" or "WDAGUtilityAccount") continue;
                if (LogonUser(name, ".", "", LOGON32_LOGON_NETWORK, 0, out var tok)) { CloseHandle(tok); blank.Add(name); }
                else if (Marshal.GetLastWin32Error() == ERROR_ACCOUNT_RESTRICTION) blank.Add(name);
            }
            _blankCache = blank;
            _blankAt = DateTime.UtcNow;
            return blank;
        }
        catch (Exception ex) { AgentCore.Log($"Blank-password check failed: {ex.Message}"); return null; }
    }

    private static string? ReadOsBuild()
    {
        try
        {
            using var k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
            var build = k?.GetValue("CurrentBuild")?.ToString();
            var ubr = k?.GetValue("UBR")?.ToString();
            return build == null ? null : ubr == null ? build : $"{build}.{ubr}";
        }
        catch { return null; }
    }
}
