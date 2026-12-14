using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace ElloraMdmAgent;

/// <summary>
/// Self-update (security audit #2).
///
///  - The download location is fixed in this build. The server can say "update now" and which
///    version it expects, but can no longer say where from.
///  - manifest.json must carry a valid ECDSA P-256 signature (manifest.sig) made with the Ellora
///    update-signing key, whose public half is compiled in below. The manifest pins the version,
///    size and SHA-256 of the new exe, so a changed chunk, an unsigned manifest or an old (downgrade)
///    manifest are all refused.
///  - The download and the helper script live in the agent's protected folder, not in %TEMP%.
///  - The new build gets 5 minutes to prove it works (healthy.txt) before the old one is restored.
/// </summary>
internal static class Updater
{
    public const string UpdateBaseUrl = "https://ellora-mdm-web.it-admin-cf1.workers.dev/agent-update/";

    // Public half of the update-signing key (SubjectPublicKeyInfo, base64). The private half is kept
    // offline by IT and is never in the repository.
    private const string UpdatePublicKey =
        "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE+Xa4yeY2o+7kpllmWgbpneDFmZuHaHWJNpWQ/yHkUjtE+32YqoeBlKAIxm0b6pFK6Whofu/aN9hKFTmmJKItpg==";

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMinutes(5) };

    public record Manifest(string Version, int ChunkCount, long TotalSize, string Sha256);

    public static bool VerifySignature(byte[] manifestBytes, string signatureB64)
    {
        using var ecdsa = ECDsa.Create();
        ecdsa.ImportSubjectPublicKeyInfo(Convert.FromBase64String(UpdatePublicKey), out _);
        return ecdsa.VerifyData(manifestBytes, Convert.FromBase64String(signatureB64.Trim()),
            HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
    }

    public static Manifest ParseManifest(byte[] manifestBytes)
    {
        using var doc = JsonDocument.Parse(manifestBytes);
        var r = doc.RootElement;
        var m = new Manifest(
            r.GetProperty("version").GetString() ?? throw new Exception("Manifest has no version."),
            r.GetProperty("chunk_count").GetInt32(),
            r.GetProperty("total_size").GetInt64(),
            r.GetProperty("sha256").GetString() ?? throw new Exception("Manifest has no SHA-256."));
        if (m.ChunkCount is < 1 or > 50 || m.TotalSize is < 1_000_000 or > 500_000_000)
            throw new Exception("Manifest values are out of range.");
        return m;
    }

    public static int CompareVersions(string a, string b)
    {
        var x = a.Split('.').Select(p => int.TryParse(p, out var n) ? n : 0).ToArray();
        var y = b.Split('.').Select(p => int.TryParse(p, out var n) ? n : 0).ToArray();
        for (int i = 0; i < Math.Max(x.Length, y.Length); i++)
        {
            var d = (i < x.Length ? x[i] : 0) - (i < y.Length ? y[i] : 0);
            if (d != 0) return d;
        }
        return 0;
    }

    public static async Task HandleAsync(AgentConfig config, AgentCore.CheckinCommand cmd)
    {
        try
        {
            string? targetVersion = null;
            if (cmd.Payload is { ValueKind: JsonValueKind.Object } p && p.TryGetProperty("target_version", out var v) && v.ValueKind == JsonValueKind.String)
                targetVersion = v.GetString();
            // Any download_url in the command is deliberately ignored.

            if (targetVersion == AgentCore.AgentVersion)
            {
                await AgentCore.ReportCommandResultAsync(config, cmd.Id, "success", new { note = $"Already on version {AgentCore.AgentVersion}." });
                return;
            }

            AgentCore.Log($"Update requested (target {targetVersion ?? "latest"}). Fetching signed manifest...");
            var manifestBytes = await Http.GetByteArrayAsync(UpdateBaseUrl + "manifest.json");
            var signature = await Http.GetStringAsync(UpdateBaseUrl + "manifest.sig");
            if (!VerifySignature(manifestBytes, signature))
                throw new Exception("The update manifest is not signed by Ellora IT. Update refused.");

            var m = ParseManifest(manifestBytes);
            if (CompareVersions(m.Version, AgentCore.AgentVersion) <= 0)
                throw new Exception($"The published build ({m.Version}) is not newer than this one ({AgentCore.AgentVersion}). Update refused.");
            if (targetVersion != null && m.Version != targetVersion)
                throw new Exception($"The published build is {m.Version}, but the dashboard asked for {targetVersion}. Publish that build first.");

            var workDir = Path.Combine(AgentConfig.InstallDir, "update");
            if (Directory.Exists(workDir)) Directory.Delete(workDir, recursive: true);
            Directory.CreateDirectory(workDir);
            var newExe = Path.Combine(workDir, "ElloraMdmAgent.new.exe");

            using (var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256))
            {
                await using var fs = File.Create(newExe);
                for (int i = 0; i < m.ChunkCount; i++)
                {
                    AgentCore.Log($"Downloading update chunk {i + 1}/{m.ChunkCount}...");
                    var bytes = await Http.GetByteArrayAsync($"{UpdateBaseUrl}chunk-{i}.bin");
                    sha.AppendData(bytes);
                    await fs.WriteAsync(bytes);
                }
                if (fs.Length != m.TotalSize) throw new Exception($"Downloaded size {fs.Length} does not match the signed size {m.TotalSize}.");
                if (!Convert.ToHexString(sha.GetHashAndReset()).Equals(m.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new Exception("The download does not match the signed checksum. Update refused.");
            }
            AgentCore.Log($"Update {m.Version} downloaded and verified against the signed manifest.");

            await AgentCore.ReportCommandResultAsync(config, cmd.Id, "success",
                new { note = $"Verified signed build {m.Version}. Restarting into it now (the previous build is restored automatically if it fails)." });

            var exePath = Environment.ProcessPath ?? AgentConfig.ExePath;
            var healthy = Path.Combine(AgentConfig.InstallDir, "healthy.txt");
            var batch = new StringBuilder()
                .Append("@echo off\r\n")
                .Append("ping -n 4 127.0.0.1 >nul\r\n")
                .Append($"copy /y \"{exePath}\" \"{exePath}.bak\" >nul\r\n")
                .Append($"del /q \"{healthy}\" >nul 2>&1\r\n")
                .Append($"copy /y \"{newExe}\" \"{exePath}\" >nul\r\n")
                .Append("if errorlevel 1 goto restore\r\n")
                .Append($"start \"\" \"{exePath}\" --run\r\n")
                // 5 minutes for the new build to check in and write healthy.txt.
                .Append("ping -n 301 127.0.0.1 >nul\r\n")
                .Append($"findstr /c:\"{m.Version}\" \"{healthy}\" >nul 2>&1\r\n")
                .Append("if errorlevel 1 goto restore\r\n")
                .Append("goto done\r\n")
                .Append(":restore\r\n")
                .Append("taskkill /f /im ElloraMdmAgent.exe >nul 2>&1\r\n")
                .Append("ping -n 3 127.0.0.1 >nul\r\n")
                .Append($"copy /y \"{exePath}.bak\" \"{exePath}\" >nul\r\n")
                .Append($"start \"\" \"{exePath}\" --run\r\n")
                .Append(":done\r\n")
                .Append($"del /q \"{newExe}\" >nul 2>&1\r\n")
                .ToString();
            var batchPath = Path.Combine(workDir, "apply-update.cmd");
            await File.WriteAllTextAsync(batchPath, batch);
            var psi = new System.Diagnostics.ProcessStartInfo("cmd.exe")
            {
                UseShellExecute = false, CreateNoWindow = true, WindowStyle = System.Diagnostics.ProcessWindowStyle.Hidden
            };
            psi.ArgumentList.Add("/c");
            psi.ArgumentList.Add(batchPath);
            System.Diagnostics.Process.Start(psi);

            AgentCore.Log("Update helper started. Exiting so the new build can be put in place.");
            Environment.Exit(0);
        }
        catch (Exception ex)
        {
            AgentCore.Log($"Agent update failed: {ex.Message}");
            await AgentCore.ReportCommandResultAsync(config, cmd.Id, "failed", new { error = ex.Message });
        }
    }
}
