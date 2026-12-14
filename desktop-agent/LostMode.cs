using System.Text.Json;
using Microsoft.Win32;

namespace ElloraMdmAgent;

/// <summary>
/// Lost mode: locks every session and shows an ownership message on the Windows sign-in screen
/// (the "legal notice" Windows displays before anyone can sign in), until IT turns it off. Location
/// keeps being reported on every check-in. The previous notice, if any, is restored afterwards.
/// </summary>
internal static class LostMode
{
    private const string PolicyKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System";
    private static string BackupPath => Path.Combine(AgentConfig.InstallDir, "lost-mode-backup.json");

    private record Backup(string? Caption, string? Text);

    public static async Task EnableAsync(AgentConfig config, AgentCore.CheckinCommand cmd, bool allowActions)
    {
        string message = "This laptop belongs to Ellora EPC Pvt. Ltd. and has been reported lost.";
        string contact = "";
        if (cmd.Payload is { ValueKind: JsonValueKind.Object } p)
        {
            if (p.TryGetProperty("message", out var m) && m.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(m.GetString())) message = m.GetString()!;
            if (p.TryGetProperty("contact", out var c) && c.ValueKind == JsonValueKind.String) contact = c.GetString() ?? "";
        }
        var text = string.IsNullOrWhiteSpace(contact) ? message : $"{message}\r\n\r\nIf found, please contact: {contact}";

        if (!allowActions)
        {
            await AgentCore.ReportCommandResultAsync(config, cmd.Id, "success", new { note = "Dry-run only: lost mode not applied." });
            return;
        }

        using (var key = Registry.LocalMachine.CreateSubKey(PolicyKey, writable: true))
        {
            if (!File.Exists(BackupPath))
            {
                var backup = new Backup(key.GetValue("LegalNoticeCaption") as string, key.GetValue("LegalNoticeText") as string);
                File.WriteAllText(BackupPath, JsonSerializer.Serialize(backup));
            }
            key.SetValue("LegalNoticeCaption", "Lost device - Ellora EPC", RegistryValueKind.String);
            key.SetValue("LegalNoticeText", text, RegistryValueKind.String);
        }

        PromptBroker.NotifyAllSessions(text, 60);
        var lockSummary = SessionLock.LockActiveSessions(dryRun: false);
        AgentCore.Log($"Lost mode on. {lockSummary}");
        await AgentCore.ReportCommandResultAsync(config, cmd.Id, "success",
            new { note = $"Lost mode on: sessions locked and the ownership message is shown on the sign-in screen. {lockSummary}" });
    }

    public static async Task DisableAsync(AgentConfig config, AgentCore.CheckinCommand cmd)
    {
        using (var key = Registry.LocalMachine.CreateSubKey(PolicyKey, writable: true))
        {
            Backup? backup = null;
            try { if (File.Exists(BackupPath)) backup = JsonSerializer.Deserialize<Backup>(File.ReadAllText(BackupPath)); } catch { }
            if (string.IsNullOrEmpty(backup?.Caption)) key.DeleteValue("LegalNoticeCaption", throwOnMissingValue: false);
            else key.SetValue("LegalNoticeCaption", backup!.Caption!, RegistryValueKind.String);
            if (string.IsNullOrEmpty(backup?.Text)) key.DeleteValue("LegalNoticeText", throwOnMissingValue: false);
            else key.SetValue("LegalNoticeText", backup!.Text!, RegistryValueKind.String);
        }
        try { File.Delete(BackupPath); } catch { }
        AgentCore.Log("Lost mode off.");
        await AgentCore.ReportCommandResultAsync(config, cmd.Id, "success", new { note = "Lost mode off: the sign-in message was removed." });
    }
}
