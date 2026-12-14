using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;

namespace ElloraMdmAgent;

/// <summary>
/// File-system permissions for the folders the agent shares with standard users (security audit #9).
/// Everything that runs as SYSTEM, or that SYSTEM starts in a user's session, must be impossible for a
/// standard user to replace.
/// </summary>
internal static class FolderSecurity
{
    private static readonly SecurityIdentifier SystemSid = new(WellKnownSidType.LocalSystemSid, null);
    private static readonly SecurityIdentifier Admins = new(WellKnownSidType.BuiltinAdministratorsSid, null);
    private static readonly SecurityIdentifier Users = new(WellKnownSidType.BuiltinUsersSid, null);
    private static readonly SecurityIdentifier CreatorOwner = new(WellKnownSidType.CreatorOwnerSid, null);

    private const InheritanceFlags All = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;

    /// <summary>SYSTEM and Administrators full control; Users read/run (or nothing). Inheritance from the parent is cut.</summary>
    public static void LockDown(string path, bool usersCanRead)
    {
        var di = Directory.CreateDirectory(path);
        var sec = new DirectorySecurity();
        sec.SetOwner(Admins);
        sec.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        sec.AddAccessRule(new FileSystemAccessRule(SystemSid, FileSystemRights.FullControl, All, PropagationFlags.None, AccessControlType.Allow));
        sec.AddAccessRule(new FileSystemAccessRule(Admins, FileSystemRights.FullControl, All, PropagationFlags.None, AccessControlType.Allow));
        if (usersCanRead)
            sec.AddAccessRule(new FileSystemAccessRule(Users, FileSystemRights.ReadAndExecute, All, PropagationFlags.None, AccessControlType.Allow));
        di.SetAccessControl(sec);
    }

    /// <summary>
    /// A drop box: every user may create files, and only the creator (and SYSTEM/Administrators)
    /// may read or change them afterwards. Users cannot edit or delete each other's files.
    /// </summary>
    public static void DropBox(string path)
    {
        var di = Directory.CreateDirectory(path);
        var sec = new DirectorySecurity();
        sec.SetOwner(Admins);
        sec.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        sec.AddAccessRule(new FileSystemAccessRule(SystemSid, FileSystemRights.FullControl, All, PropagationFlags.None, AccessControlType.Allow));
        sec.AddAccessRule(new FileSystemAccessRule(Admins, FileSystemRights.FullControl, All, PropagationFlags.None, AccessControlType.Allow));
        // This folder only: list it and create files in it.
        sec.AddAccessRule(new FileSystemAccessRule(Users,
            FileSystemRights.ReadAndExecute | FileSystemRights.CreateFiles,
            InheritanceFlags.None, PropagationFlags.None, AccessControlType.Allow));
        // Files: whoever created one has full control of it, nobody else (except SYSTEM/Admins).
        sec.AddAccessRule(new FileSystemAccessRule(CreatorOwner, FileSystemRights.FullControl, All, PropagationFlags.InheritOnly, AccessControlType.Allow));
        di.SetAccessControl(sec);
    }

    /// <summary>Owner of a file when it is a single user account; null when it is SYSTEM, a group, or unknown.</summary>
    public static string? OwnerUserName(string file)
    {
        try
        {
            var owner = new FileInfo(file).GetAccessControl().GetOwner(typeof(SecurityIdentifier)) as SecurityIdentifier;
            if (owner == null || owner.Equals(SystemSid) || owner.Equals(Admins)) return null;
            if (!owner.Value.StartsWith("S-1-5-21-", StringComparison.Ordinal)) return null; // not a user account
            var name = owner.Translate(typeof(NTAccount)).Value;
            var slash = name.LastIndexOf('\\');
            return slash >= 0 ? name[(slash + 1)..] : name;
        }
        catch { return null; }
    }

    public static string Sha256Of(string file)
    {
        using var s = File.OpenRead(file);
        return Convert.ToHexString(SHA256.HashData(s));
    }

    /// <summary>
    /// Puts an exact copy of <paramref name="source"/> at <paramref name="target"/> inside a locked-down
    /// folder, comparing content hashes (not sizes), and removes anything else found in that folder
    /// that matches <paramref name="cleanupPattern"/>, so a planted file can never be run.
    /// </summary>
    public static void PlaceTrustedCopy(string source, string target, string cleanupPattern)
    {
        var dir = Path.GetDirectoryName(target)!;
        LockDown(dir, usersCanRead: true);

        var want = Sha256Of(source);
        if (!File.Exists(target) || !Sha256Of(target).Equals(want, StringComparison.OrdinalIgnoreCase))
        {
            var tmp = target + ".new";
            File.Copy(source, tmp, overwrite: true);
            File.Move(tmp, target, overwrite: true);
        }
        // Make sure the file itself carries only the folder's permissions.
        var fs = new FileSecurity();
        fs.SetOwner(Admins);
        fs.SetAccessRuleProtection(isProtected: false, preserveInheritance: false);
        new FileInfo(target).SetAccessControl(fs);

        foreach (var f in Directory.GetFiles(dir, cleanupPattern))
            if (!string.Equals(f, target, StringComparison.OrdinalIgnoreCase)) { try { File.Delete(f); } catch { } }
    }
}
