using ChromaShift.DisplayService.Core;
using ChromaShift.DisplayService.Providers.Amd;
using Xunit;

namespace ChromaShift.DisplayService.Tests.Providers;

public sealed class AmdDisplaySelectorTests
{
    [Fact]
    public void OneNameMatchSelectsThatDisplay()
    {
        AdlxDisplayIdentity[] displays = [new("Odyssey G60SD", ""), new("VG278", "")];

        Assert.Equal(1, AmdDisplaySelector.Select("VG278", null, displays));
        // A name contained in the Windows name still matches, as before #124.
        Assert.Equal(0, AmdDisplaySelector.Select("Samsung Odyssey G60SD", null, displays));
    }

    [Fact]
    public void SameNameDisplaysWithDistinctSerialsSelectBySerial()
    {
        AdlxDisplayIdentity[] displays =
        [
            new("VG278", "Serial: JCLMQS152284\n"),
            new("VG278", "Serial: JCLMQS152285\n")
        ];

        Assert.Equal(0, AmdDisplaySelector.Select("VG278", "JCLMQS152284", displays));
        Assert.Equal(1, AmdDisplaySelector.Select("VG278", " jclmqs152285 ", displays));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("0")]
    [InlineData("123")]
    [InlineData("0000")]
    [InlineData("00000000")]
    [InlineData("Unknown")]
    public void SameNameDisplaysWithoutAUsableSerialAreAmbiguous(string? serial)
    {
        // Both EDIDs contain the unusable serial; it must not pick either display.
        AdlxDisplayIdentity[] displays = [new("VG278", $"Serial: {serial}"), new("VG278", "Serial: JCLMQS152285")];

        AssertCode(AmdDisplaySelector.AmbiguousCode, () => AmdDisplaySelector.Select("VG278", serial, displays));
    }

    [Fact]
    public void SerialThatMatchesTwoDisplaysIsAmbiguous()
    {
        // One panel on two connectors reports the same serial on both.
        AdlxDisplayIdentity[] displays = [new("Odyssey G60SD", "HNAY301023"), new("Odyssey G60SD", "HNAY301023")];

        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("Odyssey G60SD", "HNAY301023", displays));
    }

    [Fact]
    public void NoMatchIsNotFound()
    {
        AssertCode(
            AmdDisplaySelector.NotFoundCode,
            () => AmdDisplaySelector.Select("VG278", "JCLMQS152284", [new("Odyssey G60SD", "HNAY301023")]));
        AssertCode(AmdDisplaySelector.NotFoundCode, () => AmdDisplaySelector.Select("VG278", null, []));
    }

    [Fact]
    public void SerialMissingFromEveryEdidFallsBackToAUniqueName()
    {
        AdlxDisplayIdentity[] displays = [new("Odyssey G60SD", "00FFFFFFFFFFFF00"), new("VG278", "00FFFFFFFFFFFF00")];

        Assert.Equal(1, AmdDisplaySelector.Select("VG278", "JCLMQS152284", displays));
    }

    [Fact]
    public void SerialMatchesOnlyAsAWholeToken()
    {
        // A shorter serial inside a longer one, and digits inside hex-encoded EDID
        // bytes, are not matches.
        Assert.False(AmdDisplaySelector.ContainsToken("Serial: 123456", "12345"));
        Assert.False(AmdDisplaySelector.ContainsToken("00FFFFFFFFFFFF0012345678ABCD", "12345678"));
        Assert.True(AmdDisplaySelector.ContainsToken("Serial: 12345", "12345"));
        Assert.True(AmdDisplaySelector.ContainsToken("123456 12345\n", "12345"));
        Assert.True(AmdDisplaySelector.ContainsToken("12345", "12345"));

        AdlxDisplayIdentity[] displays = [new("VG278", "Serial: 123456"), new("VG278", "Serial: 12345")];
        Assert.Equal(1, AmdDisplaySelector.Select("VG278", "12345", displays));
    }

    [Fact]
    public void AnUnreadableNameOrEdidBlocksAUniqueMatchAndIsNeverSelected()
    {
        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("VG278", null, [new("VG278", ""), new(null, "")]));
        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("VG278", "JCLMQS152284", [new("VG278", "JCLMQS152284"), new("VG278", null)]));
        AssertCode(AmdDisplaySelector.NotFoundCode, () => AmdDisplaySelector.Select("VG278", null, [new(null, null)]));
    }

    private static void AssertCode(string code, Func<int> select) =>
        Assert.Equal(code, Assert.Throws<DisplayOperationException>(() => select()).Code);
}
