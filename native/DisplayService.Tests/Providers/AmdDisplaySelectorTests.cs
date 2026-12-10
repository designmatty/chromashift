using ChromaShift.DisplayService.Core;
using ChromaShift.DisplayService.Providers.Amd;
using ChromaShift.DisplayService.Tests.Services;
using Xunit;

namespace ChromaShift.DisplayService.Tests.Providers;

public sealed class AmdDisplaySelectorTests
{
    private const string Requested = "display:requested";
    private static readonly WindowsEndpoint[] OnlyRequested = [Endpoint(Requested, "amd")];

    [Fact]
    public void SerialPassSelectsWithoutReadingWindows()
    {
        AdlxDisplayIdentity[] displays =
        [
            new("VG278", "Serial: JCLMQS152284\n"),
            new("VG278", "Serial: JCLMQS152285\n")
        ];
        // Another AMD display that doesn't report the serial doesn't matter to the serial pass.
        WindowsEndpoint[] twoAmdDisplays = [Endpoint(Requested, "amd"), Endpoint("display:other", "amd")];

        Assert.Equal(0, Select("VG278", "JCLMQS152284", displays, twoAmdDisplays, NotRead));
        Assert.Equal(1, Select("VG278", " jclmqs152285 ", displays, twoAmdDisplays, NotRead));
        Assert.Equal(
            AmdDisplaySelector.SerialPass,
            AmdDisplaySelector.Evaluate("VG278", RequestedEndpoint("JCLMQS152284"), displays, twoAmdDisplays, NotRead).Pass);
    }

    [Fact]
    public void NameFallbackSelectsTheOnlyAdlxDisplayInASingleAmdWorld()
    {
        // NVIDIA and Intel endpoints don't count, and another endpoint of the same
        // panel shares its physical ID, whatever its vendor.
        WindowsEndpoint[] topology =
        [
            Endpoint(Requested, "amd"),
            Endpoint("display:unknown", "unknown", physicalId: Requested),
            Endpoint("display:nvidia-same-panel", "nvidia", physicalId: Requested),
            Endpoint("display:nvidia", "nvidia"),
            Endpoint("display:intel", "intel")
        ];

        Assert.Equal(0, Select("VG278", "JCLMQS152284", [new("VG278", "")], topology, () => topology));
        // The ADLX name may be contained in the Windows name, as before #124.
        Assert.Equal(0, Select("Samsung Odyssey G60SD", null, [new("Odyssey G60SD", null)], OnlyRequested, () => OnlyRequested));
        Assert.Equal(
            AmdDisplaySelector.NamePass,
            AmdDisplaySelector.Evaluate("VG278", RequestedEndpoint(null), [new("VG278", "")], OnlyRequested, () => OnlyRequested).Pass);
    }

    [Theory]
    [InlineData("amd")]
    [InlineData("unknown")]
    public void TwoAmdCapablePhysicalDisplaysRefuseTheNameFallback(string otherVendor)
    {
        AdlxDisplayIdentity[] onlyOneInAdlx = [new("Test display", "Serial: OTHER456")];
        WindowsEndpoint[] twoDisplays = [Endpoint(Requested, "amd"), Endpoint("display:other", otherVendor)];

        // Another AMD-capable panel in the enumeration that resolved the display.
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("Test display", "FIRST123", onlyOneInAdlx, twoDisplays, NotRead));
        // Another AMD-capable panel in the fresh enumeration.
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("Test display", "FIRST123", onlyOneInAdlx, OnlyRequested, () => twoDisplays));
    }

    [Theory]
    [InlineData("display:b")]
    [InlineData(Requested)]
    public void AnotherAmdEndpointWithTheSameSerialRefusesTheSerialPassWithoutTryingTheName(string otherPhysicalId)
    {
        // Two panels report one serial; with one manufacturer they also share a physical ID.
        WindowsEndpoint[] topology =
        [
            Endpoint(Requested, "amd", serial: "16843009"),
            Endpoint("display:b", "amd", physicalId: otherPhysicalId, serial: " 16843009 ")
        ];
        // ADLX lists only the other panel; its EDID carries the serial and its name would match.
        AdlxDisplayIdentity[] onlyTheOtherPanel = [new("Alpha 27", "Serial: 16843009")];

        var selection = AmdDisplaySelector.Evaluate(
            "Alpha 27", RequestedEndpoint("16843009"), onlyTheOtherPanel, topology, NotRead);

        Assert.Null(selection.Index);
        Assert.Equal(AmdDisplaySelector.SerialPass, selection.Pass);
        Assert.Equal(AmdDisplaySelector.AmbiguousCode, selection.Failure!.Code);
    }

    [Fact]
    public void ASharedSerialIsComparedTrimmedAndCaseInsensitively()
    {
        WindowsEndpoint[] topology =
        [
            Endpoint(Requested, "amd", serial: "ABCD1234"),
            Endpoint("display:b", "amd", physicalId: "display:b", serial: " abcd1234 ")
        ];
        AdlxDisplayIdentity[] onlyTheOtherPanel = [new("Alpha 27", "Serial: abcd1234")];

        var selection = AmdDisplaySelector.Evaluate(
            "Alpha 27", RequestedEndpoint("ABCD1234"), onlyTheOtherPanel, topology, NotRead);

        Assert.Null(selection.Index);
        Assert.Equal(AmdDisplaySelector.SerialPass, selection.Pass);
        Assert.Equal(AmdDisplaySelector.AmbiguousCode, selection.Failure!.Code);
    }

    [Fact]
    public void AnUnknownVendorEndpointSharesTheSerialOnlyAsAnotherPhysicalDisplay()
    {
        AdlxDisplayIdentity[] displays = [new("Odyssey G60SD", "Serial: HNAY301023")];
        WindowsEndpoint[] samePanel = [Endpoint(Requested, "amd"), Endpoint("display:dp", "unknown", physicalId: Requested, serial: "hnay301023")];
        WindowsEndpoint[] otherPanel = [Endpoint(Requested, "amd"), Endpoint("display:dp", "unknown", serial: "HNAY301023")];
        WindowsEndpoint[] nvidiaPanel = [Endpoint(Requested, "amd"), Endpoint("display:dp", "nvidia", serial: "HNAY301023")];

        Assert.Equal(0, Select("Odyssey G60SD", "HNAY301023", displays, samePanel, NotRead));
        Assert.Equal(0, Select("Odyssey G60SD", "HNAY301023", displays, nvidiaPanel, NotRead));
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("Odyssey G60SD", "HNAY301023", displays, otherPanel, NotRead));
    }

    [Fact]
    public void TwoAmdVendorEndpointsWithOnePhysicalIdRefuseTheNameFallback()
    {
        // A physical ID hashes manufacturer and serial, which two panels can share.
        AdlxDisplayIdentity[] onlyOneInAdlx = [new("XG2402", "00FFFFFFFFFFFF00")];
        WindowsEndpoint[] twoEndpoints = [Endpoint(Requested, "amd"), Endpoint("display:b", "amd", physicalId: Requested)];

        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("XG2402 Pro", null, onlyOneInAdlx, twoEndpoints, NotRead));
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => Select("XG2402 Pro", null, onlyOneInAdlx, OnlyRequested, () => twoEndpoints));
        Assert.Equal(2, AmdDisplaySelector.CountAmdCapableDisplays(twoEndpoints));
    }

    [Fact]
    public void TheG60sdEndpointsCountAsOneAmdCapableDisplay()
    {
        WindowsEndpoint[] topology =
        [
            Endpoint(Requested, "amd"),
            Endpoint("display:dp", "unknown", physicalId: Requested),
            Endpoint("display:vg278", "nvidia")
        ];

        Assert.Equal(1, AmdDisplaySelector.CountAmdCapableDisplays(topology));
        Assert.True(AmdDisplaySelector.IsSoleAmdDisplay(topology, RequestedEndpoint("HNAY301023")));
        Assert.Equal(2, AmdDisplaySelector.CountAmdCapableDisplays([.. topology, Endpoint("display:usb", "unknown")]));
    }

    [Fact]
    public void NameFallbackRefusesWhenTheRequestedDisplayIsMissingOrWindowsIsUnreadable()
    {
        AdlxDisplayIdentity[] displays = [new("VG278", "")];
        WindowsEndpoint[] someoneElse = [Endpoint("display:other", "amd")];
        WindowsEndpoint[] noAmdDisplay = [Endpoint(Requested, "nvidia")];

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
        var selection = AmdDisplaySelector.Evaluate(display.Name, RequestedEndpoint(display.SerialNumber), displays, OnlyRequested, NotRead);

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
            AmdDisplaySelector.Evaluate(display.Name, RequestedEndpoint(display.SerialNumber), displays, OnlyRequested, NotRead)));

        Assert.Equal(Signature(forward), Signature(reversed));
        Assert.NotEqual(Signature(forward), Signature([forward[0]]));
    }

    private static int Select(
        string displayName,
        string? serialNumber,
        IReadOnlyList<AdlxDisplayIdentity> displays,
        IReadOnlyList<WindowsEndpoint> resolvingTopology,
        Func<IReadOnlyList<WindowsEndpoint>?> readCurrentTopology) =>
        AmdDisplaySelector.Select(displayName, RequestedEndpoint(serialNumber), displays, resolvingTopology, readCurrentTopology);

    /// <summary>The requested display's endpoint; its endpoint ID is also its physical ID.</summary>
    private static WindowsEndpoint RequestedEndpoint(string? serialNumber) => new(Requested, Requested, "amd", serialNumber);

    /// <summary>A Windows endpoint; its physical ID is its endpoint ID unless given.</summary>
    private static WindowsEndpoint Endpoint(string id, string vendor, string? physicalId = null, string? serial = null) =>
        new(id, physicalId ?? id, vendor, serial);

    /// <summary>Fails the test if the selector reads Windows again.</summary>
    private static IReadOnlyList<WindowsEndpoint>? NotRead() =>
        throw new InvalidOperationException("The selector must not read the Windows list here.");

    private static void AssertCode(string code, Func<int> select) =>
        Assert.Equal(code, Assert.Throws<DisplayOperationException>(() => select()).Code);
}
