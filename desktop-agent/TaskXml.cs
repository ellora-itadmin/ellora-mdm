using System.Diagnostics;
using System.Security;
using System.Text;

namespace ElloraMdmAgent;

/// <summary>
/// Registers scheduled tasks from a Task Scheduler XML definition through schtasks.exe. This replaces
/// the earlier PowerShell one-liners built by string concatenation (code review): no script, no
/// quoting problems, and every setting (battery, time limit, restart) is set in one place. Failures
/// are returned and logged by the caller.
/// </summary>
internal static class TaskXml
{
    public enum Who { System, AnyUser, CurrentUser }
    public enum When { AtBoot, AtLogon }

    public static (bool ok, string output) Register(string name, string exe, string args, Who who, When when, bool repeatEvery5Min, bool highest)
    {
        string principal = who switch
        {
            Who.System => "<UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel>",
            Who.AnyUser => "<GroupId>S-1-5-32-545</GroupId><RunLevel>LeastPrivilege</RunLevel>",
            _ => $"<UserId>{SecurityElement.Escape(CurrentUserSid())}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>{(highest ? "HighestAvailable" : "LeastPrivilege")}</RunLevel>"
        };
        var userFilter = who == Who.CurrentUser ? $"<UserId>{SecurityElement.Escape(CurrentUserSid())}</UserId>" : "";
        string trigger = when == When.AtBoot
            ? "<BootTrigger><Enabled>true</Enabled></BootTrigger>"
            : $"<LogonTrigger><Enabled>true</Enabled>{userFilter}</LogonTrigger>";
        if (repeatEvery5Min)
        {
            // Watchdog: a second copy exits at once (single-instance mutex), so overlapping is harmless.
            trigger += "<TimeTrigger><StartBoundary>2020-01-01T00:00:00</StartBoundary><Enabled>true</Enabled>" +
                       "<Repetition><Interval>PT5M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition></TimeTrigger>";
        }

        var xml = $@"<?xml version=""1.0"" encoding=""UTF-16""?>
<Task version=""1.2"" xmlns=""http://schemas.microsoft.com/windows/2004/02/mit/task"">
  <RegistrationInfo><Author>Ellora MDM</Author><Description>Ellora MDM agent</Description></RegistrationInfo>
  <Triggers>{trigger}</Triggers>
  <Principals><Principal id=""Author"">{principal}</Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context=""Author"">
    <Exec><Command>{SecurityElement.Escape(exe)}</Command><Arguments>{SecurityElement.Escape(args)}</Arguments></Exec>
  </Actions>
</Task>";

        var file = Path.Combine(Path.GetTempPath(), $"ellora_task_{Guid.NewGuid():N}.xml");
        try
        {
            File.WriteAllText(file, xml, Encoding.Unicode);
            var psi = new ProcessStartInfo("schtasks.exe")
            {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            };
            foreach (var a in new[] { "/Create", "/TN", name, "/XML", file, "/F" }) psi.ArgumentList.Add(a);
            using var proc = Process.Start(psi)!;
            var stdout = proc.StandardOutput.ReadToEnd();
            var stderr = proc.StandardError.ReadToEnd();
            proc.WaitForExit(30_000);
            return (proc.ExitCode == 0, string.IsNullOrWhiteSpace(stderr) ? stdout : stderr);
        }
        catch (Exception ex) { return (false, ex.Message); }
        finally { try { File.Delete(file); } catch { } }
    }

    private static string CurrentUserSid()
    {
        using var id = System.Security.Principal.WindowsIdentity.GetCurrent();
        return id.User!.Value;
    }
}
