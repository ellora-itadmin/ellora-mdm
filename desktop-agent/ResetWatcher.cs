using System.Diagnostics;
using System.Management;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.Win32;

namespace ElloraMdmAgent;

/// <summary>
/// Best-effort local defence against a device user running Windows's own "Reset this PC" without going
/// through the dashboard's Wipe command:
///
///   1. Hides the "Recovery" page in Settings via registry policy (soft deterrent: a local admin can
///      revert this).
///   2. Watches for the OS reset process starting (WMI event subscription), tries to stop it and alerts
///      the dashboard.
///
/// A wipe authorised from the dashboard opens a short window (<see cref="AuthoriseReset"/>) during which
/// reset processes are left alone (security audit #8: the agent used to kill its own wipe).
/// </summary>
public static class ResetWatcher
{
    private static readonly string[] ResetProcessNames = { "systemreset.exe", "resetengine.exe", "SystemResetPlatform.exe" };
    private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
    private static ManagementEventWatcher? _watcher;
    private static DateTime _authorisedUntilUtc = DateTime.MinValue;

    /// <summary>Lets a reset run for the given time (dashboard-authorised wipe). Zero closes the window.</summary>
    public static void AuthoriseReset(TimeSpan window) => _authorisedUntilUtc = DateTime.UtcNow + window;

    private static bool ResetAuthorised => DateTime.UtcNow < _authorisedUntilUtc;

    public static void ApplySettingsHardening()
    {
        try
        {
            using var key = Registry.LocalMachine.CreateSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer");
            key?.SetValue("SettingsPageVisibility", "hide:recovery", RegistryValueKind.String);
            AgentCore.Log("Applied registry policy to hide Settings > Recovery page.");
        }
        catch (Exception ex)
        {
            AgentCore.Log($"Could not hide Recovery settings page (non-fatal): {ex.Message}");
        }
    }

    public static void Start(AgentConfig config)
    {
        try
        {
            var nameFilter = string.Join(" OR ", Array.ConvertAll(ResetProcessNames, n => $"TargetInstance.Name = '{n}'"));
            var query = new WqlEventQuery(
                $"SELECT * FROM __InstanceCreationEvent WITHIN 1 WHERE TargetInstance ISA 'Win32_Process' AND ({nameFilter})");

            _watcher = new ManagementEventWatcher(query);
            _watcher.EventArrived += (sender, e) => OnResetProcessDetected(config, e);
            _watcher.Start();
            AgentCore.Log("Local factory-reset watcher started.");
        }
        catch (Exception ex)
        {
            AgentCore.Log($"Could not start reset watcher (non-fatal, detection disabled): {ex.Message}");
        }
    }

    private static void OnResetProcessDetected(AgentConfig config, EventArrivedEventArgs e)
    {
        try
        {
            var proc = (ManagementBaseObject)e.NewEvent["TargetInstance"];
            var name = proc["Name"]?.ToString() ?? "unknown";
            var pid = Convert.ToInt32(proc["ProcessId"]);

            if (ResetAuthorised)
            {
                AgentCore.Log($"Reset process '{name}' (pid={pid}) started during a dashboard-authorised wipe; leaving it running.");
                return;
            }

            AgentCore.Log($"DETECTED local reset attempt: process '{name}' (pid={pid}) started. Attempting to block and alerting admin.");

            string blockNote;
            try
            {
                Process.GetProcessById(pid).Kill();
                blockNote = "The agent stopped the reset process.";
                AgentCore.Log("Reset process terminated by agent.");
            }
            catch (Exception killEx)
            {
                blockNote = $"The agent could NOT stop the reset process: {killEx.Message}";
                AgentCore.Log(blockNote);
            }

            _ = RaiseAlertAsync(config, "local_reset_attempt", "critical",
                $"A factory reset was started locally on this device (process: {name}) without going through the Ellora MDM dashboard. {blockNote}");
        }
        catch (Exception ex)
        {
            AgentCore.Log($"Error handling reset detection event: {ex.Message}");
        }
    }

    private static async Task RaiseAlertAsync(AgentConfig config, string type, string severity, string message)
    {
        try
        {
            var payload = JsonSerializer.Serialize(new { type, severity, message });
            var req = new HttpRequestMessage(HttpMethod.Post, $"{config.ServerUrl.TrimEnd('/')}/api/agent/alert")
            { Content = new StringContent(payload, Encoding.UTF8, "application/json") };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", config.ApiToken);
            await Http.SendAsync(req);
        }
        catch (Exception ex) { AgentCore.Log($"Failed to send reset-attempt alert: {ex.Message}"); }
    }
}
