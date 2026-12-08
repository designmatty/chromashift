using ChromaShift.DisplayService.Core;
using ChromaShift.DisplayService.Providers.Amd;
using ChromaShift.DisplayService.Tests.Services;
using Xunit;

namespace ChromaShift.DisplayService.Tests.Providers;

public sealed class AmdDisplaySelectorTests
{
    private static readonly WindowsDisplayIdentity[] NoOtherDisplays = [];

    [Fact]
    public void ASingleDisplayWithNoOtherAmdDisplayStillSelectsByName()
    {
        AdlxDisplayIdentity[] displays = [new("Odyssey G60SD", ""), new("VG278", "")];

        Assert.Equal(1, AmdDisplaySelector.Select("VG278", null, displays, NoOtherDisplays));
        // A name contained in the Windows name still matches, as before #124.
        Assert.Equal(0, AmdDisplaySelector.Select("Samsung Odyssey G60SD", null, displays, NoOtherDisplays));
        Assert.Equal(
            AmdDisplaySelector.NamePass,
            AmdDisplaySelector.Evaluate("VG278", null, displays, NoOtherDisplays).Pass);
    }

    [Fact]
    public void SameNameDisplaysWithDistinctSerialsSelectBySerial()
    {
        AdlxDisplayIdentity[] displays =
        [
            new("VG278", "Serial: JCLMQS152284\n"),
            new("VG278", "Serial: JCLMQS152285\n")
        ];

        // The serial pass is unchanged: the other same-name display does not block it.
        Assert.Equal(0, AmdDisplaySelector.Select("VG278", "JCLMQS152284", displays, [new("VG278", "JCLMQS152285")]));
        Assert.Equal(1, AmdDisplaySelector.Select("VG278", " jclmqs152285 ", displays, [new("VG278", "JCLMQS152284")]));
        Assert.Equal(
            AmdDisplaySelector.SerialPass,
            AmdDisplaySelector.Evaluate("VG278", "JCLMQS152284", displays, null).Pass);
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

        AssertCode(AmdDisplaySelector.AmbiguousCode, () => AmdDisplaySelector.Select("VG278", serial, displays, NoOtherDisplays));
    }

    [Fact]
    public void SerialThatMatchesTwoDisplaysIsAmbiguousEvenWhenOnlyOneNameMatches()
    {
        // The names alone would pick the first display; a shared serial must not fall back to them.
        AdlxDisplayIdentity[] displays = [new("Odyssey G60SD", "HNAY301023"), new("Other model", "HNAY301023")];

        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("Odyssey G60SD", "HNAY301023", displays, NoOtherDisplays));
    }

    [Fact]
    public void NoMatchIsNotFound()
    {
        AssertCode(
            AmdDisplaySelector.NotFoundCode,
            () => AmdDisplaySelector.Select("VG278", "JCLMQS152284", [new("Odyssey G60SD", "HNAY301023")], NoOtherDisplays));
        AssertCode(AmdDisplaySelector.NotFoundCode, () => AmdDisplaySelector.Select("VG278", null, [], NoOtherDisplays));
    }

    [Fact]
    public void SerialMissingFromEveryEdidFallsBackToAUniqueName()
    {
        // Another AMD display of a different model, with its own serial, does not block.
        AdlxDisplayIdentity[] displays = [new("Odyssey G60SD", "00FFFFFFFFFFFF00"), new("VG278", "00FFFFFFFFFFFF00")];

        Assert.Equal(1, AmdDisplaySelector.Select("VG278", "JCLMQS152284", displays, [new("Odyssey G60SD", "HNAY301023")]));
    }

    [Fact]
    public void NameFallbackIsRefusedWhenAnotherWindowsDisplaySharesTheName()
    {
        // #124 review: Windows lists two same-model displays; ADLX briefly lists only the other one.
        AdlxDisplayIdentity[] displays = [new("Test display", "Serial: OTHER456")];

        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("Test display", "FIRST123", displays, [new("Test display", "OTHER456")]));
        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("Test display", null, [new("Test display", "")], [new("Test display", null)]));
        // The other display's Windows name contains the ADLX name, so it could own it too.
        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("VG278", null, [new("VG278", "")], [new("ASUS VG278", null)]));
    }

    [Fact]
    public void NameFallbackIsRefusedWhenAnotherWindowsDisplayClaimsTheCandidateBySerial()
    {
        // The other display has a different Windows name, but the only name match carries its serial.
        AdlxDisplayIdentity[] displays = [new("VG278", "Serial: JCLMQS152284\n")];

        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("VG278", null, displays, [new("Generic PnP Monitor", "JCLMQS152284")]));
        // An unusable serial on the other display claims nothing.
        Assert.Equal(0, AmdDisplaySelector.Select("VG278", null, [new("VG278", "Serial: 0\n")], [new("Generic PnP Monitor", "0")]));
    }

    [Fact]
    public void NameFallbackFailsClosedWithoutTheWindowsList()
    {
        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("VG278", null, [new("VG278", "")], null));
        // A serial match needs no Windows list.
        Assert.Equal(0, AmdDisplaySelector.Select("VG278", "JCLMQS152284", [new("VG278", "JCLMQS152284")], null));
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
        Assert.Equal(1, AmdDisplaySelector.Select("VG278", "12345", displays, NoOtherDisplays));
    }

    [Fact]
    public void AnUnreadableFieldBlocksAConfirmedMatchInItsOwnPassAndIsNeverSelected()
    {
        // One confirmed match plus an unreadable field in the same pass is ambiguous.
        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("VG278", null, [new("VG278", ""), new(null, "")], NoOtherDisplays));
        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => AmdDisplaySelector.Select("VG278", "JCLMQS152284", [new("VG278", "JCLMQS152284"), new("VG278", null)], NoOtherDisplays));
        // With no confirmed match, unreadable fields alone are not found.
        AssertCode(AmdDisplaySelector.NotFoundCode, () => AmdDisplaySelector.Select("VG278", null, [new(null, null)], NoOtherDisplays));
        AssertCode(
            AmdDisplaySelector.NotFoundCode,
            () => AmdDisplaySelector.Select("VG278", null, [new(null, ""), new(null, "")], NoOtherDisplays));
        // A positive match in the other pass survives an unreadable field on the only display.
        Assert.Equal(0, AmdDisplaySelector.Select("VG278", "JCLMQS152284", [new("VG278", null)], NoOtherDisplays));
        Assert.Equal(0, AmdDisplaySelector.Select("VG278", "JCLMQS152284", [new(null, "JCLMQS152284")], NoOtherDisplays));
    }

    [Fact]
    public void SelectionLogExplainsThePassesWithoutTheSerialOrEdidText()
    {
        var display = HdrDisplaySafetyTests.Display(hdr: false, "amd") with { Name = "VG278", SerialNumber = "JCLMQS152284" };
        AdlxDisplayIdentity[] displays = [new("VG278", "Serial: JCLMQS152284\n"), new("VG278", "XJCLMQS152284"), new(null, null)];
        var selection = AmdDisplaySelector.Evaluate(display.Name, display.SerialNumber, displays, NoOtherDisplays);

        var entry = AmdDisplaySelectionLog.Create(display, displays, NoOtherDisplays, selection);

        var json = entry.ToJsonString();
        Assert.DoesNotContain("JCLMQS152284", json, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("Serial:", json, StringComparison.Ordinal);
        Assert.Equal("AmdDisplaySelectionFailed", entry["eventName"]!.GetValue<string>());
        Assert.Equal("warning", entry["level"]!.GetValue<string>());
        Assert.Equal(AmdDisplaySelector.SerialPass, entry["pass"]!.GetValue<string>());
        Assert.Equal(AmdDisplaySelector.AmbiguousCode, entry["code"]!.GetValue<string>());
        Assert.Equal(3, entry["adlxDisplayCount"]!.GetValue<int>());
        Assert.Equal(0, entry["otherAmdDisplayCount"]!.GetValue<int>());
        var token = entry["adlxDisplays"]![0]!;
        Assert.True(token["nameMatch"]!.GetValue<bool>());
        Assert.Equal("text", token["edid"]!.GetValue<string>());
        Assert.Equal("token", token["serial"]!.GetValue<string>());
        Assert.Equal("whitespace", token["serialBefore"]!.GetValue<string>());
        Assert.Equal("whitespace", token["serialAfter"]!.GetValue<string>());
        var embedded = entry["adlxDisplays"]![1]!;
        Assert.Equal("embedded", embedded["serial"]!.GetValue<string>());
        Assert.Equal("letter", embedded["serialBefore"]!.GetValue<string>());
        Assert.Equal("edge", embedded["serialAfter"]!.GetValue<string>());
        var unreadable = entry["adlxDisplays"]![2]!.AsObject();
        Assert.Equal("unreadable", unreadable["edid"]!.GetValue<string>());
        Assert.Null(unreadable["nameMatch"]);
        Assert.False(unreadable.ContainsKey("serial"));
    }

    private static void AssertCode(string code, Func<int> select) =>
        Assert.Equal(code, Assert.Throws<DisplayOperationException>(() => select()).Code);
}
