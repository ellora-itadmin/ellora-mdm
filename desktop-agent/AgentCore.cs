using System.Diagnostics.Eventing.Reader;
using System.Linq;
using System.Management;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace ElloraMdmAgent;

/// <summary>
/// Core agent logic shared by the GUI enrollment flow and the headless background check-in loop.
/// </summary>
public static class AgentCore
{
    // Bumped for every build that is rolled out. Reported on every check-in; must match the version in
    // the signed update manifest (scripts/package-agent.ps1 reads it from here).
    public const string AgentVersion = "2026.12.14.1";

    public const string DefaultServerUrl = "https://ellora-mdm-api.it-admin-cf1.workers.dev";
    public const int CheckinIntervalMs = 15_000;

    private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };

    // ------------------------------------------------------------------------------------------
    // Logging, with rotation (code review): agent.log is kept under 5 MB, plus 3 older files.
    // ------------------------------------------------------------------------------------------
    private const long MaxLogBytes = 5 * 1024 * 1024;
    private const int KeepLogs = 3;
    private static readonly object LogLock = new();
    private static readonly DateTime StartedUtc = DateTime.UtcNow;
    private static string? _lastError;
    private static DateTime? _lastErrorUtc;

    public static void Log(string message)
    {
        try
        {
            lock (LogLock)
            {
                Directory.CreateDirectory(AgentConfig.InstallDir);
                var path = AgentConfig.LogPath;
                var fi = new FileInfo(path);
                if (fi.Exists && fi.Length > MaxLogBytes)
                {
                    for (int i = KeepLogs - 1; i >= 1; i--)
                    {
                        var older = $"{path}.{i}";
                        if (File.Exists(older)) File.Move(older, $"{path}.{i + 1}", overwrite: true);
                    }
                    File.Move(path, $"{path}.1", overwrite: true);
                    var extra = $"{path}.{KeepLogs + 1}";
                    if (File.Exists(extra)) File.Delete(extra);
                }
                File.AppendAllText(path, $"[{DateTime.UtcNow:o}] {message}{Environment.NewLine}");
            }
            if (message.Contains("fail", StringComparison.OrdinalIgnoreCase) || message.Contains("error", StringComparison.OrdinalIgnoreCase))
            {
                _lastError = message.Length > 300 ? message[..300] : message;
                _lastErrorUtc = DateTime.UtcNow;
            }
        }
        catch { /* logging must never crash the agent */ }
    }

    private static long LogBytes()
    {
        try { return new FileInfo(AgentConfig.LogPath).Length; } catch { return 0; }
    }

    // ------------------------------------------------------------------------------------------
    // Enrollment
    // ------------------------------------------------------------------------------------------
    public record EnrollResult(bool Ok, string? ApiToken, long DeviceId, string? DeviceUuid, string? Error);

    /// <summary>Enrolls with a one-time device code or a company enrollment key ("EK-...").</summary>
    public static async Task<EnrollResult> EnrollAsync(string enrollmentCode, string serverUrl)
    {
        try
        {
            var payload = JsonSerializer.Serialize(new
            {
                enrollment_code = enrollmentCode.Trim(),
                hostname = Environment.MachineName,
                platform = "windows"
            });
            var content = new StringContent(payload, Encoding.UTF8, "application/json");
            var res = await Http.PostAsync($"{serverUrl.TrimEnd('/')}/api/agent/enroll", content);
            var body = await res.Content.ReadAsStringAsync();

            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;

            if (!res.IsSuccessStatusCode)
            {
                var err = root.TryGetProperty("error", out var e) ? e.GetString() : res.ReasonPhrase;
                return new EnrollResult(false, null, 0, null, err);
            }

            var apiToken = root.GetProperty("api_token").GetString()!;
            var deviceId = root.GetProperty("device_id").GetInt64();
            var deviceUuid = root.GetProperty("device_uuid").GetString();
            return new EnrollResult(true, apiToken, deviceId, deviceUuid, null);
        }
        catch (Exception ex)
        {
            return new EnrollResult(false, null, 0, null, ex.Message);
        }
    }

    // ------------------------------------------------------------------------------------------
    // Inventory
    // ------------------------------------------------------------------------------------------
    public class Inventory
    {
        [JsonPropertyName("hostname")] public string Hostname { get; set; } = Environment.MachineName;
        [JsonPropertyName("platform")] public string Platform { get; set; } = "windows";
        [JsonPropertyName("os_version")] public string OsVersion { get; set; } = "";
        [JsonPropertyName("arch")] public string Arch { get; set; } = "";
        [JsonPropertyName("total_memory_mb")] public long TotalMemoryMb { get; set; }
        [JsonPropertyName("free_memory_mb")] public long FreeMemoryMb { get; set; }
        [JsonPropertyName("cpu_model")] public string CpuModel { get; set; } = "";
        [JsonPropertyName("uptime_seconds")] public long UptimeSeconds { get; set; }
        [JsonPropertyName("serial_number")] public string? SerialNumber { get; set; }
        [JsonPropertyName("agent_version")] public string AgentVersion { get; set; } = AgentCore.AgentVersion;
        [JsonPropertyName("logged_in_user")] public string? LoggedInUser { get; set; } = SessionLock.CurrentUserName();
        [JsonPropertyName("is_elevated")] public bool IsElevated { get; set; } = Installer.IsElevated;
        [JsonPropertyName("local_users")] public List<string>? LocalUsers { get; set; }
        [JsonPropertyName("disk_free_gb")] public double? DiskFreeGb { get; set; }
        [JsonPropertyName("disk_total_gb")] public double? DiskTotalGb { get; set; }
        [JsonPropertyName("public_key")] public string? PublicKey { get; set; }
        [JsonPropertyName("security")] public Posture.Report? Security { get; set; }
        [JsonPropertyName("agent_health")] public object? AgentHealth { get; set; }
        // Location is no longer looked up by the laptop (security audit #18): the server uses
        // Cloudflare's own city-level location of the check-in request instead of a third-party service.
    }

    // Enabled local accounts, for the dashboard's password-reset dropdown. Cached (slow WMI query).
    private static List<string>? _cachedLocalUsers;
    private static DateTime _localUsersAtUtc = DateTime.MinValue;

    private static List<string> GetLocalUsers()
    {
        if (_cachedLocalUsers != null && DateTime.UtcNow - _localUsersAtUtc < TimeSpan.FromMinutes(10))
            return _cachedLocalUsers;

        var users = new List<string>();
        try
        {
            using var searcher = new ManagementObjectSearcher("SELECT Name, Disabled FROM Win32_UserAccount WHERE LocalAccount = True");
            foreach (var obj in searcher.Get())
            {
                var name = obj["Name"]?.ToString();
                var disabled = obj["Disabled"] is bool b && b;
                if (string.IsNullOrWhiteSpace(name) || disabled) continue;
                if (name is "DefaultAccount" or "Guest" or "WDAGUtilityAccount") continue;
                users.Add(name);
            }
            users.Sort(StringComparer.OrdinalIgnoreCase);
            _cachedLocalUsers = users;
            _localUsersAtUtc = DateTime.UtcNow;
        }
        catch (Exception ex) { Log($"Local user enumeration failed: {ex.Message}"); }

        return _cachedLocalUsers ?? users;
    }

    public static Inventory CollectInventory()
    {
        var inv = new Inventory
        {
            LocalUsers = GetLocalUsers(),
            OsVersion = $"{Environment.OSVersion.VersionString}",
            Arch = Environment.Is64BitOperatingSystem ? "x64" : "x86",
            UptimeSeconds = (long)(Environment.TickCount64 / 1000),
            PublicKey = DeviceKey.PublicKey(),
            Security = Posture.Current(),
            AgentHealth = new
            {
                last_error = _lastError,
                last_error_at = _lastErrorUtc?.ToString("o"),
                log_bytes = LogBytes(),
                service_mode = AgentConfig.IsSystemAccount,
                started_at = StartedUtc.ToString("o")
            }
        };

        try
        {
            var drive = new DriveInfo(Environment.GetEnvironmentVariable("SystemDrive") ?? "C:");
            inv.DiskFreeGb = Math.Round(drive.AvailableFreeSpace / 1073741824.0, 1);
            inv.DiskTotalGb = Math.Round(drive.TotalSize / 1073741824.0, 1);
        }
        catch (Exception ex) { Log($"Disk space query failed: {ex.Message}"); }

        try
        {
            using var searcher = new ManagementObjectSearcher("SELECT TotalVisibleMemorySize, FreePhysicalMemory FROM Win32_OperatingSystem");
            foreach (var obj in searcher.Get())
            {
                inv.TotalMemoryMb = Convert.ToInt64(obj["TotalVisibleMemorySize"]) / 1024;
                inv.FreeMemoryMb = Convert.ToInt64(obj["FreePhysicalMemory"]) / 1024;
            }
        }
        catch (Exception ex) { Log($"WMI memory query failed: {ex.Message}"); }

        try
        {
            using var searcher = new ManagementObjectSearcher("SELECT Name FROM Win32_Processor");
            foreach (var obj in searcher.Get())
            {
                inv.CpuModel = obj["Name"]?.ToString()?.Trim() ?? "unknown";
                break;
            }
        }
        catch (Exception ex) { Log($"WMI CPU query failed: {ex.Message}"); }

        try
        {
            using var searcher = new ManagementObjectSearcher("SELECT SerialNumber FROM Win32_BIOS");
            foreach (var obj in searcher.Get())
            {
                var sn = obj["SerialNumber"]?.ToString()?.Trim();
                // Placeholders like "System Serial Number" or "To be filled by O.E.M." mean unknown.
                if (!string.IsNullOrWhiteSpace(sn) && !sn.Contains("O.E.M", StringComparison.OrdinalIgnoreCase)
                    && !sn.Equals("System Serial Number", StringComparison.OrdinalIgnoreCase))
                {
                    inv.SerialNumber = sn;
                }
                break;
            }
        }
        catch (Exception ex) { Log($"WMI BIOS serial query failed: {ex.Message}"); }

        return inv;
    }

    // ------------------------------------------------------------------------------------------
    // Check-in
    // ------------------------------------------------------------------------------------------
    public record CheckinCommand(long Id, string Type, JsonElement? Payload);
    public record CheckinResult(bool Ok, List<CheckinCommand> Commands, string? Error, int StatusCode = 0, string? ErrorCode = null, string? RotateToken = null);

    private static HttpRequestMessage AgentRequest(AgentConfig config, HttpMethod method, string path, object? body = null)
    {
        var req = new HttpRequestMessage(method, $"{config.ServerUrl.TrimEnd('/')}{path}");
        if (body != null) req.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", config.ApiToken);
        return req;
    }

    public static async Task<CheckinResult> CheckinAsync(AgentConfig config)
    {
        try
        {
            var inv = CollectInventory();
            var res = await Http.SendAsync(AgentRequest(config, HttpMethod.Post, "/api/agent/checkin", new { inventory = inv }));
            var body = await res.Content.ReadAsStringAsync();
            if (!res.IsSuccessStatusCode)
            {
                string? code = null;
                try { using var e = JsonDocument.Parse(body); if (e.RootElement.TryGetProperty("code", out var c)) code = c.GetString(); } catch { }
                return new CheckinResult(false, new(), body.Length > 300 ? body[..300] : body, (int)res.StatusCode, code);
            }

            using var doc = JsonDocument.Parse(body);
            var commands = new List<CheckinCommand>();
            if (doc.RootElement.TryGetProperty("commands", out var cmdsEl))
            {
                foreach (var c in cmdsEl.EnumerateArray())
                {
                    commands.Add(new CheckinCommand(
                        c.GetProperty("id").GetInt64(),
                        c.GetProperty("type").GetString() ?? "",
                        // .Clone(): the element must outlive `doc`.
                        c.TryGetProperty("payload", out var p) ? p.Clone() : null));
                }
            }
            string? rotate = doc.RootElement.TryGetProperty("rotate_token", out var rt) && rt.ValueKind == JsonValueKind.String ? rt.GetString() : null;
            return new CheckinResult(true, commands, null, (int)res.StatusCode, null, rotate);
        }
        catch (Exception ex)
        {
            return new CheckinResult(false, new(), ex.Message);
        }
    }

    // ------------------------------------------------------------------------------------------
    // Event log shipping (Critical + Error only), every 5 minutes, at most 30 entries per log.
    // ------------------------------------------------------------------------------------------
    private record ShippableEvent(string log_name, string level, string? source, int? event_id, string message, string logged_at);

    private static DateTime _lastEventsShipCheckUtc = DateTime.MinValue;
    private static readonly TimeSpan EventsShipInterval = TimeSpan.FromMinutes(5);

    public static async Task ShipEventLogsAsync(AgentConfig config)
    {
        if (DateTime.UtcNow - _lastEventsShipCheckUtc < EventsShipInterval) return;
        _lastEventsShipCheckUtc = DateTime.UtcNow;

        var sinceUtc = DateTime.TryParse(config.LastEventsSyncUtc, null,
            System.Globalization.DateTimeStyles.RoundtripKind, out var parsed)
            ? parsed
            : DateTime.UtcNow.AddHours(-1);

        var events = new List<ShippableEvent>();
        foreach (var logName in new[] { "System", "Application", "Security" })
        {
            try
            {
                var queryStr = $"*[System[(Level=1 or Level=2) and TimeCreated[@SystemTime >= '{sinceUtc:yyyy-MM-ddTHH:mm:ss.fffZ}']]]";
                var query = new EventLogQuery(logName, PathType.LogName, queryStr) { ReverseDirection = true };
                using var reader = new EventLogReader(query);

                int count = 0;
                for (var rec = reader.ReadEvent(); rec != null && count < 30; rec = reader.ReadEvent())
                {
                    using (rec)
                    {
                        string level = rec.Level switch { 1 => "Critical", 2 => "Error", 3 => "Warning", _ => "Information" };
                        string message;
                        try { message = rec.FormatDescription() ?? $"Event ID {rec.Id}"; }
                        catch { message = $"Event ID {rec.Id} (source: {rec.ProviderName})"; }

                        events.Add(new ShippableEvent(
                            logName, level, rec.ProviderName, rec.Id,
                            message, (rec.TimeCreated ?? DateTime.UtcNow).ToUniversalTime().ToString("o")));
                    }
                    count++;
                }
            }
            catch (Exception ex)
            {
                Log($"Event log '{logName}' not accessible/queryable: {ex.Message}");
            }
        }

        if (events.Count == 0)
        {
            config.LastEventsSyncUtc = DateTime.UtcNow.ToString("o");
            config.Save();
            return;
        }

        try
        {
            var res = await Http.SendAsync(AgentRequest(config, HttpMethod.Post, "/api/agent/events", new { events }));
            var body = await res.Content.ReadAsStringAsync();
            // A throttled upload is not a success: keep the sync point so nothing is lost.
            if (res.IsSuccessStatusCode && !body.Contains("\"throttled\":true"))
            {
                Log($"Shipped {events.Count} event log entries.");
                config.LastEventsSyncUtc = DateTime.UtcNow.ToString("o");
                config.Save();
            }
            else if (!res.IsSuccessStatusCode)
            {
                Log($"Event log shipping failed: {res.StatusCode}");
            }
        }
        catch (Exception ex) { Log($"Event log shipping failed: {ex.Message}"); }
    }

    // ------------------------------------------------------------------------------------------
    // Installed software (registry Uninstall keys, machine and every loaded user profile).
    // ------------------------------------------------------------------------------------------
    private record InstalledApp(string name, string? version);

    private static List<InstalledApp> CollectInstalledSoftware()
    {
        var apps = new Dictionary<string, InstalledApp>(StringComparer.OrdinalIgnoreCase);
        var roots = new List<(Microsoft.Win32.RegistryKey hive, string path)>
        {
            (Microsoft.Win32.Registry.LocalMachine, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
            (Microsoft.Win32.Registry.LocalMachine, @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
            (Microsoft.Win32.Registry.CurrentUser, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        };

        try
        {
            foreach (var sid in Microsoft.Win32.Registry.Users.GetSubKeyNames())
            {
                if (!sid.StartsWith("S-1-5-21", StringComparison.OrdinalIgnoreCase)) continue;
                roots.Add((Microsoft.Win32.Registry.Users, $@"{sid}\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"));
            }
        }
        catch (Exception ex) { Log($"Could not enumerate HKEY_USERS profiles for software scan: {ex.Message}"); }

        foreach (var (hive, path) in roots)
        {
            try
            {
                using var uninstallKey = hive.OpenSubKey(path);
                if (uninstallKey == null) continue;

                foreach (var subKeyName in uninstallKey.GetSubKeyNames())
                {
                    try
                    {
                        using var sub = uninstallKey.OpenSubKey(subKeyName);
                        if (sub == null) continue;

                        var name = sub.GetValue("DisplayName") as string;
                        if (string.IsNullOrWhiteSpace(name)) continue;
                        if (sub.GetValue("SystemComponent") is int sc && sc == 1) continue;
                        if (sub.GetValue("ParentKeyName") != null) continue; // update sub-entries

                        var version = sub.GetValue("DisplayVersion") as string;
                        apps[name] = new InstalledApp(name.Trim(), version?.Trim());
                    }
                    catch { /* skip unreadable subkey */ }
                }
            }
            catch (Exception ex) { Log($"Registry software scan of '{path}' failed: {ex.Message}"); }
        }

        return apps.Values.OrderBy(a => a.name, StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static DateTime _lastSoftwareShipCheckUtc = DateTime.MinValue;
    private static readonly TimeSpan SoftwareShipInterval = TimeSpan.FromMinutes(30);

    public static async Task ShipInstalledSoftwareAsync(AgentConfig config)
    {
        if (DateTime.UtcNow - _lastSoftwareShipCheckUtc < SoftwareShipInterval) return;
        _lastSoftwareShipCheckUtc = DateTime.UtcNow;

        try
        {
            var software = CollectInstalledSoftware();
            var res = await Http.SendAsync(AgentRequest(config, HttpMethod.Post, "/api/agent/software", new { software }));
            if (res.IsSuccessStatusCode) Log($"Shipped {software.Count} installed software entries.");
            else Log($"Software inventory shipping failed: {res.StatusCode}");
        }
        catch (Exception ex) { Log($"Software inventory shipping failed: {ex.Message}"); }
    }

    public enum TokenValidity { Valid, Invalid, UnknownNetworkError }

    /// <summary>
    /// Used by the setup wizard: is the locally cached enrollment still known to the server?
    /// A definite 401 means stale; a network failure is ambiguous and never treated as "deleted".
    /// </summary>
    public static async Task<TokenValidity> ValidateTokenAsync(AgentConfig config)
    {
        try
        {
            var res = await Http.SendAsync(AgentRequest(config, HttpMethod.Get, "/api/agent/validate"));
            if (res.StatusCode == System.Net.HttpStatusCode.Unauthorized || res.StatusCode == System.Net.HttpStatusCode.NotFound)
                return TokenValidity.Invalid;
            return res.IsSuccessStatusCode ? TokenValidity.Valid : TokenValidity.UnknownNetworkError;
        }
        catch (Exception ex)
        {
            Log($"Enrollment validation check failed (network issue, not treated as deregistered): {ex.Message}");
            return TokenValidity.UnknownNetworkError;
        }
    }

    public static async Task ReportCommandResultAsync(AgentConfig config, long commandId, string status, object result)
    {
        try
        {
            await Http.SendAsync(AgentRequest(config, HttpMethod.Post, "/api/agent/command-result",
                new { command_id = commandId, status, result }));
        }
        catch (Exception ex) { Log($"Failed to report command result: {ex.Message}"); }
    }

    // ------------------------------------------------------------------------------------------
    // Commands. Only this fixed list exists; anything else is refused.
    // ------------------------------------------------------------------------------------------
    public static async Task HandleCommandAsync(AgentConfig config, CheckinCommand cmd, bool allowActions)
    {
        Log($"Received command '{cmd.Type}' (id={cmd.Id})");
        try
        {
            switch (cmd.Type)
            {
                case "wipe": await Wipe.HandleAsync(config, cmd, allowActions); return;
                case "update_agent": await Updater.HandleAsync(config, cmd); return;
                case "reset_password": await HandleResetPasswordAsync(config, cmd); return;
                case "get_log": await HandleGetLogAsync(config, cmd); return;
                case "lock": await HandleLockAsync(config, cmd, allowActions); return;
                case "restart": await HandleRestartAsync(config, cmd, allowActions); return;
                case "lost_mode_on": await LostMode.EnableAsync(config, cmd, allowActions); return;
                case "lost_mode_off": await LostMode.DisableAsync(config, cmd); return;
                default:
                    await ReportCommandResultAsync(config, cmd.Id, "failed", new { error = $"Unsupported command '{cmd.Type}'." });
                    return;
            }
        }
        catch (Exception ex)
        {
            Log($"Command '{cmd.Type}' failed: {ex.Message}");
            await ReportCommandResultAsync(config, cmd.Id, "failed", new { error = ex.Message });
        }
    }

    private static async Task HandleGetLogAsync(AgentConfig config, CheckinCommand cmd)
    {
        var path = AgentConfig.LogPath;
        var lines = File.Exists(path) ? File.ReadAllLines(path).TakeLast(200).ToArray() : new[] { "(no log file yet)" };
        var text = string.Join("\n", lines);
        if (text.Length > 24000) text = text[^24000..];
        await ReportCommandResultAsync(config, cmd.Id, "success", new
        {
            note = $"Agent log, last {lines.Length} lines (v{AgentVersion}, elevated={Installer.IsElevated}, system={AgentConfig.IsSystemAccount})",
            log = text
        });
    }

    private static async Task HandleLockAsync(AgentConfig config, CheckinCommand cmd, bool allowActions)
    {
        var summary = SessionLock.LockActiveSessions(dryRun: !allowActions);
        Log($"Lock: {summary}");
        await ReportCommandResultAsync(config, cmd.Id, "success", new { note = summary });
    }

    /// <summary>Restart with a 5-minute warning on screen, so nobody loses unsaved work without notice.</summary>
    private static async Task HandleRestartAsync(AgentConfig config, CheckinCommand cmd, bool allowActions)
    {
        int delay = 300;
        if (cmd.Payload is { ValueKind: JsonValueKind.Object } p && p.TryGetProperty("delay_seconds", out var d) && d.TryGetInt32(out var s))
            delay = Math.Clamp(s, 30, 3600);
        var message = $"Your IT team has scheduled a restart of this computer in {delay / 60} minutes. Please save your work.";

        if (!allowActions)
        {
            await ReportCommandResultAsync(config, cmd.Id, "success", new { note = $"Dry-run only. Would restart in {delay} seconds." });
            return;
        }

        var psi = new System.Diagnostics.ProcessStartInfo("shutdown.exe") { UseShellExecute = false, CreateNoWindow = true };
        foreach (var a in new[] { "/r", "/t", delay.ToString(), "/c", message, "/d", "p:4:1" }) psi.ArgumentList.Add(a);
        using var proc = System.Diagnostics.Process.Start(psi)!;
        proc.WaitForExit(10_000);
        if (proc.ExitCode != 0) throw new Exception($"Windows refused the restart (shutdown.exe exit code {proc.ExitCode}).");
        Log($"Restart scheduled in {delay} seconds.");
        await ReportCommandResultAsync(config, cmd.Id, "success", new { note = $"Users were warned; the computer restarts in {delay / 60} minutes." });
    }

    /// <summary>
    /// Sets a local Windows account's password via `net user` (arguments passed discretely, never
    /// through a shell). New agents receive the password encrypted to this laptop's own key (security
    /// audit #11); the plain form is still accepted from older server data for one hour at most.
    /// The password is never logged or reported.
    /// </summary>
    private static async Task HandleResetPasswordAsync(AgentConfig config, CheckinCommand cmd)
    {
        string? username = null, newPassword = null;
        bool mustChange = false;
        if (cmd.Payload is { ValueKind: JsonValueKind.Object } p)
        {
            if (p.TryGetProperty("username", out var u) && u.ValueKind == JsonValueKind.String) username = u.GetString();
            if (p.TryGetProperty("encrypted_password", out var enc) && enc.ValueKind == JsonValueKind.String)
            {
                try { newPassword = DeviceKey.Decrypt(enc.GetString()!); }
                catch (Exception ex)
                {
                    await ReportCommandResultAsync(config, cmd.Id, "failed", new { error = $"Could not decrypt the new password on this device: {ex.Message}" });
                    return;
                }
            }
            else if (p.TryGetProperty("new_password", out var pw) && pw.ValueKind == JsonValueKind.String) newPassword = pw.GetString();
            if (p.TryGetProperty("must_change", out var mc) && mc.ValueKind == JsonValueKind.True) mustChange = true;
        }

        Log($"Password reset requested for local account '{username}'.");

        if (string.IsNullOrWhiteSpace(username) || string.IsNullOrEmpty(newPassword) || newPassword.StartsWith('/'))
        {
            await ReportCommandResultAsync(config, cmd.Id, "failed", new { error = "Invalid username or password in request." });
            return;
        }

        var (code, err) = await RunNetUserAsync(new[] { "user", username!, newPassword! });
        newPassword = null;
        if (code != 0)
        {
            string reason = err.Contains("5") && err.Contains("denied", StringComparison.OrdinalIgnoreCase)
                ? "Access denied: the agent is not running with administrator rights, so Windows refused the change."
                : err.Contains("2221") || err.Contains("could not be found", StringComparison.OrdinalIgnoreCase)
                    ? $"No local account named '{username}' on this device (Microsoft-account and domain logins can't be reset this way)."
                    : $"Windows rejected the change: {err.Trim()}";
            Log($"Password reset failed (exit {code}).");
            await ReportCommandResultAsync(config, cmd.Id, "failed", new { error = reason });
            return;
        }

        if (mustChange) await RunNetUserAsync(new[] { "user", username!, "/logonpasswordchg:yes" });

        Log($"Password for '{username}' was reset.");
        await ReportCommandResultAsync(config, cmd.Id, "success",
            new { note = $"Password for local account '{username}' was reset." + (mustChange ? " User must set a new password at next sign-in." : "") });
    }

    private static async Task<(int code, string err)> RunNetUserAsync(string[] args)
    {
        var psi = new System.Diagnostics.ProcessStartInfo("net.exe")
        {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        foreach (var a in args) psi.ArgumentList.Add(a);
        using var proc = System.Diagnostics.Process.Start(psi)!;
        var stderr = await proc.StandardError.ReadToEndAsync();
        var stdout = await proc.StandardOutput.ReadToEndAsync();
        await proc.WaitForExitAsync();
        return (proc.ExitCode, string.IsNullOrWhiteSpace(stderr) ? stdout : stderr);
    }

    // ------------------------------------------------------------------------------------------
    // App usage upload
    // ------------------------------------------------------------------------------------------
    private static DateTime _lastUsageShipUtc = DateTime.MinValue;

    /// <summary>Uploads cumulative per-day app usage (the server stores at most every 30 minutes).</summary>
    public static async Task ShipUsageAsync(AgentConfig config)
    {
        if (DateTime.UtcNow - _lastUsageShipUtc < TimeSpan.FromMinutes(30)) return;
        _lastUsageShipUtc = DateTime.UtcNow;
        try
        {
            var days = UsageTracker.ReadRecent()
                .Select(d => new
                {
                    date = d.Date,
                    user = d.User,
                    apps = d.Apps.Select(kv => new { exe = kv.Key, name = kv.Value.Name, seconds = kv.Value.Seconds }).ToList()
                }).ToList();
            if (days.Count == 0) return;

            var res = await Http.SendAsync(AgentRequest(config, HttpMethod.Post, "/api/agent/usage", new { days }));
            if (!res.IsSuccessStatusCode) Log($"Usage upload failed: {res.StatusCode}");
        }
        catch (Exception ex) { Log($"Usage upload failed: {ex.Message}"); }
    }

    private static bool _healthyMarked;
    private static bool _migrationTried;

    /// <summary>
    /// Written after the first successful check-in of each start. An update's helper script looks for it
    /// to confirm the new build really works, and puts the previous build back if it never appears.
    /// </summary>
    private static void MarkHealthy()
    {
        if (_healthyMarked) return;
        try
        {
            File.WriteAllText(Path.Combine(AgentConfig.InstallDir, "healthy.txt"), AgentVersion);
            // Updates started by older agents look for the marker in the old per-user folder.
            if (Directory.Exists(AgentConfig.LegacyDir)) { try { File.WriteAllText(Path.Combine(AgentConfig.LegacyDir, "healthy.txt"), AgentVersion); } catch { } }
            _healthyMarked = true;
        }
        catch { }
    }

    /// <summary>
    /// (Elevated agents only.) Places a verified copy of this build in the locked-down shared folder and
    /// registers a logon task that starts `--track` for every user.
    /// </summary>
    private static void EnsureUsageHelper()
    {
        try
        {
            if (!Installer.IsElevated) return;
            var shared = PromptBroker.SharedExe();
            var (ok, output) = TaskXml.Register("ElloraMDMUsage", shared, "--track", TaskXml.Who.AnyUser, TaskXml.When.AtLogon, repeatEvery5Min: false, highest: false);
            Log(ok ? $"Usage helper task registered for all users ({AgentVersion})." : $"Usage helper task not registered: {output.Trim()}");
        }
        catch (Exception ex) { Log($"Usage helper setup failed (non-fatal): {ex.Message}"); }
    }

    // ------------------------------------------------------------------------------------------
    // Main loop
    // ------------------------------------------------------------------------------------------

    // Security audit #12: a 401 alone no longer uninstalls the agent. Only an explicit
    // "device_retired" answer does; any other rejection must persist for 3 days first, so a server
    // mistake can never remove the agent from the whole fleet at once.
    private static readonly TimeSpan UnknownTokenGracePeriod = TimeSpan.FromDays(3);

    public static async Task RunLoopAsync(bool allowActions, CancellationToken ct)
    {
        var config = AgentConfig.Load();
        if (config == null)
        {
            Log("No agent-config.json found. Run the enrollment wizard first.");
            return;
        }

        Log($"Ellora MDM Agent {AgentVersion} starting. Server: {config.ServerUrl}. Action mode: {(allowActions ? "LIVE" : "DRY-RUN")}. Elevated (administrator): {Installer.IsElevated}");

        ResetWatcher.ApplySettingsHardening();
        ResetWatcher.Start(config);

        UsageTracker.EnsureUsageDir();
        if (!AgentConfig.IsSystemAccount && UsageTracker.TryOwnSession()) _ = Task.Run(() => UsageTracker.RunAsync(ct));
        _ = Task.Run(EnsureUsageHelper);
        if (AgentConfig.IsSystemAccount)
        {
            // As a service we have no desktop of our own, so start a tracker in each signed-in user's session.
            _ = Task.Run(async () =>
            {
                try { await Task.Delay(TimeSpan.FromSeconds(20), ct); } catch (TaskCanceledException) { return; }
                while (!ct.IsCancellationRequested)
                {
                    PromptBroker.EnsureTrackersInAllSessions();
                    try { await Task.Delay(TimeSpan.FromMinutes(15), ct); } catch (TaskCanceledException) { break; }
                }
            });
        }

        while (!ct.IsCancellationRequested)
        {
            // Every tick is isolated: an unexpected exception must never kill the loop.
            try
            {
                var result = await CheckinAsync(config);
                if (result.Ok)
                {
                    MarkHealthy();
                    if (config.FirstUnauthorizedUtc != null) { config.FirstUnauthorizedUtc = null; config.Save(); }

                    if (!string.IsNullOrEmpty(result.RotateToken))
                    {
                        // The server switches to the new token the first time we use it, so it is
                        // only used once it is safely on disk; otherwise the old one stays valid.
                        var previous = config.ApiToken;
                        config.ApiToken = result.RotateToken;
                        try { config.Save(); Log("Device token rotated."); }
                        catch (Exception ex) { config.ApiToken = previous; Log($"Token rotation postponed (could not save config): {ex.Message}"); }
                    }

                    if (result.Commands.Count > 0) Log($"Check-in ok. {result.Commands.Count} pending command(s).");
                    foreach (var cmd in result.Commands)
                        await HandleCommandAsync(config, cmd, allowActions);

                    await ShipEventLogsAsync(config);
                    await ShipInstalledSoftwareAsync(config);
                    await ShipUsageAsync(config);
                    if (!_migrationTried) { _migrationTried = true; ServiceMode.MigrateFromUserAgent(); }
                }
                else if (result.StatusCode == 401 && result.ErrorCode == "device_retired")
                {
                    Log("The dashboard retired or deleted this device. Removing the agent.");
                    Installer.Deregister();
                    return;
                }
                else if (result.StatusCode == 401)
                {
                    var now = DateTime.UtcNow;
                    if (config.FirstUnauthorizedUtc == null)
                    {
                        config.FirstUnauthorizedUtc = now.ToString("o");
                        config.Save();
                    }
                    var since = DateTime.Parse(config.FirstUnauthorizedUtc, null, System.Globalization.DateTimeStyles.RoundtripKind);
                    if (now - since > UnknownTokenGracePeriod)
                    {
                        Log($"The server has rejected this device's token continuously since {since:u}. Removing the agent.");
                        Installer.Deregister();
                        return;
                    }
                    Log($"Check-in rejected (401, {result.ErrorCode ?? "no code"}). Keeping the agent; will retry. Rejected since {since:u}.");
                    try { await Task.Delay(TimeSpan.FromMinutes(5), ct); } catch (TaskCanceledException) { break; }
                    continue;
                }
                else
                {
                    Log($"Check-in error: {result.Error}");
                }
            }
            catch (Exception ex)
            {
                Log($"Unexpected error in check-in loop tick (continuing): {ex.Message}");
            }

            try { await Task.Delay(CheckinIntervalMs, ct); } catch (TaskCanceledException) { break; }
        }
    }
}
