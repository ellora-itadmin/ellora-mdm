using System.Diagnostics;
using System.Management;
using System.Text;

namespace ElloraMdmAgent;

/// <summary>
/// Remote factory reset (security audit #7 and #8).
///
/// Before: the laptop asked whoever was sitting at it for the Ellora master password, and the agent's
/// own reset watcher then killed the reset it had just started. Now:
///   - The wipe is authorised in the dashboard (admin re-enters their password and types the device
///     name). Nothing is typed on the laptop.
///   - The agent tells ResetWatcher that a reset is authorised for the next 30 minutes, so it is not
///     blocked by our own tamper protection.
///   - It uses Windows' built-in MDM RemoteWipe (the same mechanism Intune uses) through the WMI bridge,
///     which needs no user interaction. If Windows refuses it, the command fails with the reason and
///     nothing is erased (no half-started interactive reset that the user at the laptop could cancel).
///   - "success" is only reported once Windows has accepted the reset.
/// </summary>
internal static class Wipe
{
    public static async Task HandleAsync(AgentConfig config, AgentCore.CheckinCommand cmd, bool allowActions)
    {
        if (!allowActions)
        {
            await AgentCore.ReportCommandResultAsync(config, cmd.Id, "failed", new { note = "Dry-run agent: wipe not performed." });
            return;
        }
        if (!AgentConfig.IsSystemAccount && !Installer.IsElevated)
        {
            await AgentCore.ReportCommandResultAsync(config, cmd.Id, "failed", new { error = "The agent is not running with administrator rights, so Windows will not allow a remote reset." });
            return;
        }

        ResetWatcher.AuthoriseReset(TimeSpan.FromMinutes(30));
        AgentCore.Log("Wipe authorised from the dashboard. Starting Windows reset.");
        await AgentCore.ReportCommandResultAsync(config, cmd.Id, "in_progress", new { note = "Wipe received by the device. Starting Windows reset..." });

        string? mdmError = null;
        try
        {
            InvokeMdmWipe();
            AgentCore.Log("Windows accepted the MDM remote wipe. The device will restart and erase itself.");
            await AgentCore.ReportCommandResultAsync(config, cmd.Id, "success",
                new { note = "Windows accepted the remote wipe. The laptop restarts and resets itself to factory settings; the agent is removed with it." });
            return;
        }
        catch (Exception ex) { mdmError = ex.Message; AgentCore.Log($"MDM remote wipe was not accepted: {ex.Message}"); }

        try
        {
            if (InvokeMdmWipeViaPowerShell(out var psError))
            {
                await AgentCore.ReportCommandResultAsync(config, cmd.Id, "success",
                    new { note = "Windows accepted the remote wipe. The laptop restarts and resets itself to factory settings." });
                return;
            }
            mdmError += $" / {psError}";
        }
        catch (Exception ex) { mdmError += $" / {ex.Message}"; }

        ResetWatcher.AuthoriseReset(TimeSpan.Zero);
        await AgentCore.ReportCommandResultAsync(config, cmd.Id, "failed",
            new { error = $"Windows refused the remote wipe on this device ({mdmError}). Nothing was erased. Reset it in person or with Microsoft Intune." });
    }

    // root\cimv2\mdm\dmmap is only usable as SYSTEM, which is how the service agent runs.
    private static void InvokeMdmWipe()
    {
        var scope = new ManagementScope(@"root\cimv2\mdm\dmmap");
        scope.Connect();
        using var searcher = new ManagementObjectSearcher(scope,
            new ObjectQuery("SELECT * FROM MDM_RemoteWipe WHERE ParentID='./Vendor/MSFT' AND InstanceID='RemoteWipe'"));
        foreach (ManagementObject wipe in searcher.Get())
        {
            using (wipe)
            {
                var inParams = wipe.GetMethodParameters("doWipeMethod");
                inParams["param"] = "";
                wipe.InvokeMethod("doWipeMethod", inParams, null);
                return;
            }
        }
        throw new Exception("MDM_RemoteWipe is not available on this edition of Windows.");
    }

    // Some builds only accept the call through the CIM (MI) API, which PowerShell uses.
    private static bool InvokeMdmWipeViaPowerShell(out string error)
    {
        const string script =
            "$ErrorActionPreference='Stop';" +
            "$ns='root\\cimv2\\mdm\\dmmap';" +
            "$i=Get-CimInstance -Namespace $ns -ClassName MDM_RemoteWipe -Filter \"ParentID='./Vendor/MSFT' and InstanceID='RemoteWipe'\";" +
            "$s=New-CimSession;" +
            "$p=New-Object Microsoft.Management.Infrastructure.CimMethodParametersCollection;" +
            "$p.Add([Microsoft.Management.Infrastructure.CimMethodParameter]::Create('param','','String','In'));" +
            "$s.InvokeMethod($ns,$i,'doWipeMethod',$p) | Out-Null";
        var psi = new ProcessStartInfo("powershell.exe")
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardOutput = true
        };
        foreach (var a in new[] { "-NoProfile", "-NonInteractive", "-EncodedCommand", Convert.ToBase64String(Encoding.Unicode.GetBytes(script)) })
            psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        var err = p.StandardError.ReadToEnd();
        p.WaitForExit(120_000);
        error = err.Trim();
        return p.ExitCode == 0;
    }
}
