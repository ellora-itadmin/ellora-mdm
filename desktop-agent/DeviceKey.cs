using System.Security.Cryptography;

namespace ElloraMdmAgent;

/// <summary>
/// The laptop's own RSA key pair (security audit #11). The public half is sent to the server, which
/// encrypts a new Windows password with it, so the password is never stored readable in the database
/// and only this laptop can decrypt it.
///
/// The private key is a non-exportable Windows machine key (CNG, Microsoft Software Key Storage
/// Provider): it never exists as a file and only SYSTEM / Administrators can use it.
/// </summary>
internal static class DeviceKey
{
    private const string KeyName = "ElloraMDM-DeviceKey-v1";
    private static string? _publicKeyB64;

    private static CngKey? OpenOrCreate()
    {
        if (!Installer.IsElevated) return null;
        var provider = CngProvider.MicrosoftSoftwareKeyStorageProvider;
        if (CngKey.Exists(KeyName, provider, CngKeyOpenOptions.MachineKey))
            return CngKey.Open(KeyName, provider, CngKeyOpenOptions.MachineKey);

        var p = new CngKeyCreationParameters
        {
            Provider = provider,
            KeyCreationOptions = CngKeyCreationOptions.MachineKey,
            ExportPolicy = CngExportPolicies.None,
            KeyUsage = CngKeyUsages.Decryption
        };
        p.Parameters.Add(new CngProperty("Length", BitConverter.GetBytes(2048), CngPropertyOptions.None));
        return CngKey.Create(CngAlgorithm.Rsa, KeyName, p);
    }

    /// <summary>Base64 SubjectPublicKeyInfo, or null when the agent cannot hold a machine key (not elevated).</summary>
    public static string? PublicKey()
    {
        if (_publicKeyB64 != null) return _publicKeyB64;
        try
        {
            using var key = OpenOrCreate();
            if (key == null) return null;
            using var rsa = new RSACng(key);
            _publicKeyB64 = Convert.ToBase64String(rsa.ExportSubjectPublicKeyInfo());
            return _publicKeyB64;
        }
        catch (Exception ex) { AgentCore.Log($"Device key unavailable (password resets fall back to the short-lived method): {ex.Message}"); return null; }
    }

    public static string Decrypt(string cipherB64)
    {
        using var key = OpenOrCreate() ?? throw new InvalidOperationException("The device key is not available.");
        using var rsa = new RSACng(key);
        var plain = rsa.Decrypt(Convert.FromBase64String(cipherB64), RSAEncryptionPadding.OaepSHA256);
        return System.Text.Encoding.UTF8.GetString(plain);
    }

    /// <summary>Removes the key when the agent is uninstalled.</summary>
    public static void Delete()
    {
        try
        {
            if (CngKey.Exists(KeyName, CngProvider.MicrosoftSoftwareKeyStorageProvider, CngKeyOpenOptions.MachineKey))
                CngKey.Open(KeyName, CngProvider.MicrosoftSoftwareKeyStorageProvider, CngKeyOpenOptions.MachineKey).Delete();
        }
        catch { }
    }
}
