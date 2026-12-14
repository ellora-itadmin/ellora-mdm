using ElloraMdmAgent;
using Xunit;

namespace ElloraMdmAgent.Tests;

// Security audit #2: updates must be signed, never downgraded, and their manifest must be sane.
public class UpdaterTests
{
    private static string Fixture(string name) => Path.Combine(AppContext.BaseDirectory, "fixtures", name);

    [Fact]
    public void Accepts_a_manifest_signed_by_the_packaging_script()
    {
        var manifest = File.ReadAllBytes(Fixture("manifest.json"));
        var sig = File.ReadAllText(Fixture("manifest.sig"));
        Assert.True(Updater.VerifySignature(manifest, sig));
    }

    [Fact]
    public void Rejects_a_manifest_changed_after_signing()
    {
        var manifest = File.ReadAllBytes(Fixture("manifest.json"));
        manifest[manifest.Length / 2] ^= 0x01;
        var sig = File.ReadAllText(Fixture("manifest.sig"));
        Assert.False(Updater.VerifySignature(manifest, sig));
    }

    [Fact]
    public void Rejects_a_signature_from_another_key()
    {
        var manifest = File.ReadAllBytes(Fixture("manifest.json"));
        using var other = System.Security.Cryptography.ECDsa.Create(System.Security.Cryptography.ECCurve.NamedCurves.nistP256);
        var forged = Convert.ToBase64String(other.SignData(manifest, System.Security.Cryptography.HashAlgorithmName.SHA256,
            System.Security.Cryptography.DSASignatureFormat.IeeeP1363FixedFieldConcatenation));
        Assert.False(Updater.VerifySignature(manifest, forged));
    }

    [Theory]
    [InlineData("2026.12.14.2", "2026.12.14.1", 1)]
    [InlineData("2026.12.14.10", "2026.12.14.9", 1)]
    [InlineData("2026.10.26.6", "2026.12.14.1", -1)]
    [InlineData("2026.12.14.1", "2026.12.14.1", 0)]
    public void Compares_versions_numerically(string a, string b, int sign)
    {
        Assert.Equal(sign, Math.Sign(Updater.CompareVersions(a, b)));
    }

    [Fact]
    public void Parses_the_signed_fields()
    {
        var m = Updater.ParseManifest(File.ReadAllBytes(Fixture("manifest.json")));
        Assert.Equal("0.0.0.1", m.Version);
        Assert.Equal(1, m.ChunkCount);
    }

    [Fact]
    public void Refuses_out_of_range_manifests()
    {
        var bad = System.Text.Encoding.UTF8.GetBytes("{\"version\":\"9.9.9.9\",\"chunk_count\":5000,\"total_size\":10,\"sha256\":\"00\"}");
        Assert.ThrowsAny<Exception>(() => Updater.ParseManifest(bad));
    }

    [Fact]
    public void The_update_location_is_fixed_in_the_build()
    {
        Assert.Equal("https://ellora-mdm-web.it-admin-cf1.workers.dev/agent-update/", Updater.UpdateBaseUrl);
    }
}
