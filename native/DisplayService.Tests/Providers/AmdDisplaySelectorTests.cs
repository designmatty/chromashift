using ChromaShift.DisplayService.Core;
using ChromaShift.DisplayService.Providers.Amd;
using ChromaShift.DisplayService.Tests.Services;
using Xunit;

namespace ChromaShift.DisplayService.Tests.Providers;

public sealed class AmdDisplaySelectorTests
{
    private const string Requested = "display:requested";
    private static readonly WindowsEndpoint[] OnlyRequested = [new(Requested, "amd")];

    [Fact]
    public void SerialPassSelectsWithoutReadingWindows()
    {
        AdlxDisplayIdentity[] displays =
        [
            new("VG278", "Serial: JCLMQS152284\n"),
            new("VG278", "Serial: JCLMQS152285\n")
        ];
        // Two AMD displays in Windows don't matter to the serial pass.
        WindowsEndpoint[] twoAmdDisplays = [new(Requested, "amd"), new("display:other", "amd")];

        Assert.Equal(0, Select("VG278", "JCLMQS152284", displays, twoAmdDisplays, NotRead));
        Assert.Equal(1, Select("VG278", " jclmqs152285 ", displays, twoAmdDisplays, NotRead));
        Assert.Equal(
            AmdDisplaySelector.SerialPass,
            AmdDisplaySelector.Evaluate("VG278", "JCLMQS152284", Requested, displays, twoAmdDisplays, NotRead).Pass);
    }

    [Fact]
    public void NameFallbackSelectsTheOnlyAdlxDisplayInASingleAmdWorld()
    {
        // NVIDIA and Intel endpoints don't count, and another endpoint of the same
        // panel shares its physical ID, whatever its vendor.
        WindowsEndpoint[] topology =
        [
            new(Requested, "amd"),
            new(Requested, "unknown"),
            new(Requested, "nvidia"),
            new("display:nvidia", "nvidia"),
            new("display:intel", "intel")
        ];

        Assert.Equal(0, Select("VG278", "JCLMQS152284", [new("VG278", "")], topology, () => topology));
        // The ADLX name may be contained in the Windows name, as before #124.
        Assert.Equal(0, Select("Samsung Odyssey G60SD", null, [new("Odyssey G60SD", null)], OnlyRequested, () => OnlyRequested));
        Assert.Equal(
            AmdDisplaySelector.NamePass,
            AmdDisplaySelector.Evaluate("VG278", null, Requested, [new("VG278", "")], OnlyRequested, () => OnlyRequested).Pass);
    }

    [Theory]
    [InlineData("amd")]
    [InlineData("unknown")]
    public void TwoAmdCapablePhysicalDisplaysRefuseTheNameFallback(string otherVendor)
    {
        AdlxDisplayIdentity[] onlyOneInAdlx = [new("Test display", "Serial: OTHER456")];
        WindowsEndpoint[] twoDisplays = [new(Requested, "amd"), new("display:other", otherVendor)];

        // Another AMD-capable panel in the enumeration that resolved the display.
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("Test display", "FIRST123", onlyOneInAdlx, twoDisplays, NotRead));
        // Another AMD-capable panel in the fresh enumeration.
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("Test display", "FIRST123", onlyOneInAdlx, OnlyRequested, () => twoDisplays));
    }

    [Fact]
    public void NameFallbackRefusesWhenTheRequestedDisplayIsMissingOrWindowsIsUnreadable()
    {
        AdlxDisplayIdentity[] displays = [new("VG278", "")];
        WindowsEndpoint[] someoneElse = [new("display:other", "amd")];
        WindowsEndpoint[] noAmdDisplay = [new(Requested, "nvidia")];

        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("VG278", null, displays, someoneElse, NotRead));
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("VG278", null, displays, OnlyRequested, () => someoneElse));
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("VG278", null, displays, OnlyRequested, () => noAmdDisplay));
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("VG278", null, displays, OnlyRequested, () => null));
    }

    [Fact]
    public void NameFallbackRefusesWhenAdlxListsMoreThanOneDisplay()
    {
        // Even different models, and even with a single AMD display in Windows.
        AdlxDisplayIdentity[] differentModels = [new("VG278", ""), new("Odyssey G60SD", "")];

        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("VG278", "JCLMQS152284", differentModels, OnlyRequested, NotRead));
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("VG278", null, [new("VG278", ""), new(null, "")], OnlyRequested, NotRead));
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

        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("VG278", serial, displays, OnlyRequested, () => OnlyRequested));
    }

    [Fact]
    public void SerialThatMatchesTwoDisplaysIsAmbiguousEvenWhenOnlyOneNameMatches()
    {
        // The names alone would pick the first display; a shared serial must not fall back to them.
        AdlxDisplayIdentity[] displays = [new("Odyssey G60SD", "HNAY301023"), new("Other model", "HNAY301023")];

        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => Select("Odyssey G60SD", "HNAY301023", displays, OnlyRequested, NotRead));
    }

    [Fact]
    public void NoConfirmedMatchIsNotFound()
    {
        AssertCode(
            AmdDisplaySelector.NotFoundCode,
            () => Select("VG278", "JCLMQS152284", [new("Odyssey G60SD", "HNAY301023")], OnlyRequested, NotRead));
        AssertCode(AmdDisplaySelector.NotFoundCode, () => Select("VG278", null, [], OnlyRequested, NotRead));
        // Unreadable names alone confirm nothing.
        AssertCode(AmdDisplaySelector.NotFoundCode, () => Select("VG278", null, [new(null, null)], OnlyRequested, NotRead));
        AssertCode(AmdDisplaySelector.NotFoundCode, () => Select("VG278", null, [new(null, ""), new(null, "")], OnlyRequested, NotRead));
    }

    [Fact]
    public void AnUnreadableFieldBlocksAConfirmedSerialMatchAndIsNeverSelected()
    {
        AssertCode(
            AmdDisplaySelector.AmbiguousCode,
            () => Select("VG278", "JCLMQS152284", [new("VG278", "JCLMQS152284"), new("VG278", null)], OnlyRequested, NotRead));
        // A positive match in either pass survives an unreadable field on the only display.
        Assert.Equal(0, Select("VG278", "JCLMQS152284", [new("VG278", null)], OnlyRequested, () => OnlyRequested));
        Assert.Equal(0, Select("VG278", "JCLMQS152284", [new(null, "JCLMQS152284")], OnlyRequested, NotRead));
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
        Assert.Equal(1, Select("VG278", "12345", displays, OnlyRequested, NotRead));
    }

    [Fact]
    public void SelectionLogCarriesNoSerialEdidTextOrAdlxName()
    {
        var display = HdrDisplaySafetyTests.Display(hdr: false, "amd") with { Name = "VG278", SerialNumber = "JCLMQS152284" };
        AdlxDisplayIdentity[] displays =
        [
            new("ADLX alias JCLMQS152284", "Serial: JCLMQS152284\n"),
            new("VG278", "XJCLMQS152284"),
            new(null, null)
        ];
        var selection = AmdDisplaySelector.Evaluate(display.Name, display.SerialNumber, Requested, displays, OnlyRequested, NotRead);

        var entry = AmdDisplaySelectionLog.Create(display, displays, new(1, "notRead", null), selection);

        var json = entry.ToJsonString();
        Assert.DoesNotContain("JCLMQS152284", json, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("Serial:", json, StringComparison.Ordinal);
        Assert.DoesNotContain("ADLX alias", json, StringComparison.Ordinal);
        Assert.Equal("AmdDisplaySelectionFailed", entry["eventName"]!.GetValue<string>());
        Assert.Equal("warning", entry["level"]!.GetValue<string>());
        Assert.Equal(AmdDisplaySelector.SerialPass, entry["pass"]!.GetValue<string>());
        Assert.Equal(AmdDisplaySelector.AmbiguousCode, entry["code"]!.GetValue<string>());
        Assert.Equal(3, entry["adlxDisplayCount"]!.GetValue<int>());
        Assert.Equal(1, entry["amdDisplaysWhenResolved"]!.GetValue<int>());
        Assert.Equal("notRead", entry["currentWindowsList"]!.GetValue<string>());
        var token = entry["adlxDisplays"]![0]!;
        Assert.True(token["nameReadable"]!.GetValue<bool>());
        Assert.False(token["nameMatch"]!.GetValue<bool>());
        Assert.Equal("text", token["edid"]!.GetValue<string>());
        Assert.Equal("token", token["serial"]!.GetValue<string>());
        Assert.Equal("whitespace", token["serialBefore"]!.GetValue<string>());
        Assert.Equal("whitespace", token["serialAfter"]!.GetValue<string>());
        var embedded = entry["adlxDisplays"]![1]!;
        Assert.True(embedded["nameMatch"]!.GetValue<bool>());
        Assert.Equal("embedded", embedded["serial"]!.GetValue<string>());
        Assert.Equal("letter", embedded["serialBefore"]!.GetValue<string>());
        Assert.Equal("edge", embedded["serialAfter"]!.GetValue<string>());
        var unreadable = entry["adlxDisplays"]![2]!.AsObject();
        Assert.False(unreadable["nameReadable"]!.GetValue<bool>());
        Assert.Equal("unreadable", unreadable["edid"]!.GetValue<string>());
        Assert.False(unreadable.ContainsKey("serial"));
    }

    [Fact]
    public void SelectionLogSignatureIgnoresAdlxOrder()
    {
        var display = HdrDisplaySafetyTests.Display(hdr: false, "amd") with { Name = "VG278", SerialNumber = "JCLMQS152284" };
        AdlxDisplayIdentity[] forward = [new("VG278", "Serial: JCLMQS152284"), new("Odyssey G60SD", "Serial: HNAY301023")];
        AdlxDisplayIdentity[] reversed = [forward[1], forward[0]];

        string Signature(AdlxDisplayIdentity[] displays) => AmdDisplaySelectionLog.Signature(AmdDisplaySelectionLog.Create(
            display,
            displays,
            new(1, "notRead", null),
            AmdDisplaySelector.Evaluate(display.Name, display.SerialNumber, Requested, displays, OnlyRequested, NotRead)));

        Assert.Equal(Signature(forward), Signature(reversed));
        Assert.NotEqual(Signature(forward), Signature([forward[0]]));
    }

    private static int Select(
        string displayName,
        string? serialNumber,
        IReadOnlyList<AdlxDisplayIdentity> displays,
        IReadOnlyList<WindowsEndpoint> resolvingTopology,
        Func<IReadOnlyList<WindowsEndpoint>?> readCurrentTopology) =>
        AmdDisplaySelector.Select(displayName, serialNumber, Requested, displays, resolvingTopology, readCurrentTopology);

    /// <summary>Fails the test if the selector reads Windows again.</summary>
    private static IReadOnlyList<WindowsEndpoint>? NotRead() =>
        throw new InvalidOperationException("The selector must not read the Windows list here.");

    private static void AssertCode(string code, Func<int> select) =>
        Assert.Equal(code, Assert.Throws<DisplayOperationException>(() => select()).Code);
}
