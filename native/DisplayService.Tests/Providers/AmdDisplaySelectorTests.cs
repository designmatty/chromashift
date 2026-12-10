using System.Text;
using ChromaShift.DisplayService.Core;
using ChromaShift.DisplayService.Providers.Amd;
using ChromaShift.DisplayService.Tests.Services;
using Xunit;

namespace ChromaShift.DisplayService.Tests.Providers;

public sealed class AmdDisplaySelectorTests
{
    [Fact]
    public void HexEdidSerialDistinguishesTwoSameModelDisplays()
    {
        var first = Display("VG278", "AUS", "27A2", "JCLMQS152284");
        var second = Display("VG278", "AUS", "27A2", "JCLMQS152285");
        AdlxDisplayIdentity[] adlx =
        [
            new("VG278", HexEdid("AUS", 0x27A2, asciiSerial: "JCLMQS152284", friendlyName: "VG278")),
            new("VG278", HexEdid("AUS", 0x27A2, asciiSerial: "JCLMQS152285", friendlyName: "VG278", extensionBlocks: 1, spaced: true))
        ];

        Assert.Equal(0, AmdDisplaySelector.Select(first, adlx));
        Assert.Equal(1, AmdDisplaySelector.Select(second, adlx));
        Assert.Equal(1, AmdDisplaySelector.Select(second with { SerialNumber = " jclmqs152285 " }, adlx));
    }

    [Fact]
    public void HexEdidNumericSerialAndManufacturerDistinguishSharedSerials()
    {
        var alpha = Display("Alpha 27", "AAA", "1111", "16843009");
        var beta = Display("Beta 24", "BBB", "2222", "16843009");
        var alphaEdid = HexEdid("AAA", 0x1111, numericSerial: 16843009, friendlyName: "Alpha 27");
        var betaEdid = HexEdid("BBB", 0x2222, numericSerial: 16843009, friendlyName: "Beta 24");

        Assert.Equal(0, AmdDisplaySelector.Select(alpha, [new("Alpha 27", alphaEdid), new("Beta 24", betaEdid)]));
        Assert.Equal(1, AmdDisplaySelector.Select(beta, [new("Alpha 27", alphaEdid), new("Beta 24", betaEdid)]));

        // If ADLX omits Alpha and lists only Beta, Beta's EDID conflicts and never matches Alpha.
        AssertCode(AmdDisplaySelector.NotFoundCode, () => AmdDisplaySelector.Select(alpha, [new("Beta 24", betaEdid)]));
    }

    [Fact]
    public void HexEdidProductCodeDistinguishesTwoCablesOfTheSameMonitor()
    {
        var hdmi = Display("Odyssey G60SD", "SAM", "75C2", "HNAY301023");
        var dp = Display("Odyssey G60SD", "SAM", "75CB", "HNAY301023");
        AdlxDisplayIdentity[] adlx =
        [
            new("Odyssey G60SD", HexEdid("SAM", 0x75C2, asciiSerial: "HNAY301023", friendlyName: "Odyssey G60SD")),
            new("Odyssey G60SD", HexEdid("SAM", 0x75CB, asciiSerial: "HNAY301023", friendlyName: "Odyssey G60SD"))
        ];

        Assert.Equal(0, AmdDisplaySelector.Select(hdmi, adlx));
        Assert.Equal(1, AmdDisplaySelector.Select(dp, adlx));
    }

    [Fact]
    public void MissingFirstDisplayNeverFallsBackToSameModelWithDifferentEdidSerial()
    {
        var first = Display("VG278", "AUS", "27A2", "FIRST123");
        var onlySecond = new AdlxDisplayIdentity("VG278", HexEdid("AUS", 0x27A2, asciiSerial: "OTHER456", friendlyName: "VG278"));

        AssertCode(AmdDisplaySelector.NotFoundCode, () => AmdDisplaySelector.Select(first, [onlySecond]));
    }

    [Fact]
    public void DuplicateEdidIdentityIsAmbiguousEvenWhenOnlyOneNameMatches()
    {
        var requested = Display("Odyssey G60SD", "SAM", "75C2", "HNAY301023");
        var edid = HexEdid("SAM", 0x75C2, asciiSerial: "HNAY301023", friendlyName: "Odyssey G60SD");
        AdlxDisplayIdentity[] adlx = [new("Odyssey G60SD", edid), new("Other model", edid)];

        AssertCode(AmdDisplaySelector.AmbiguousCode, () => AmdDisplaySelector.Select(requested, adlx));
    }

    [Fact]
    public void FourHexWindowsFallbackManufacturerDoesNotConflictWithDecodedEdid()
    {
        var display = Display("VG278", "0469", "27A2", "JCLMQS152284");
        var edid = HexEdid("AUS", 0x27A2, asciiSerial: "JCLMQS152284", friendlyName: "VG278");

        Assert.Equal(0, AmdDisplaySelector.Select(display, [new("VG278", edid)]));
    }

    [Fact]
    public void PlainTextEdidSerialMatchesOnlyAsAWholeToken()
    {
        Assert.False(AmdDisplaySelector.ContainsToken("Serial: 123456", "12345"));
        Assert.False(AmdDisplaySelector.ContainsToken("00FFFFFFFFFFFF0012345678ABCD", "12345678"));
        Assert.True(AmdDisplaySelector.ContainsToken("Serial: 12345", "12345"));
        Assert.True(AmdDisplaySelector.ContainsToken("123456 12345\n", "12345"));

        var display = Display("VG278", "AUS", "27A2", "12345");
        AdlxDisplayIdentity[] adlx = [new("VG278", "Serial: 123456"), new("VG278", "Serial: 12345")];
        Assert.Equal(1, AmdDisplaySelector.Select(display, adlx));
    }

    [Fact]
    public void UniqueNameFallbackSelectsDistinctModelsAndContainedNames()
    {
        var vg278 = Display("VG278", "AUS", "27A2", null);
        var g60sd = Display("Samsung Odyssey G60SD", "SAM", "75C2", null);
        AdlxDisplayIdentity[] adlx = [new("VG278", ""), new("Odyssey G60SD", "")];

        Assert.Equal(0, AmdDisplaySelector.Select(vg278, adlx));
        Assert.Equal(1, AmdDisplaySelector.Select(g60sd, adlx));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("0")]
    [InlineData("123")]
    [InlineData("0000")]
    [InlineData("00000000")]
    [InlineData("Unknown")]
    public void SameNameDisplaysWithoutAUsableSerialFailClosedAsAmbiguous(string? serial)
    {
        var display = Display("VG278", "AUS", "27A2", serial);
        AdlxDisplayIdentity[] adlx = [new("VG278", $"Serial: {serial}"), new("VG278", "")];

        AssertCode(AmdDisplaySelector.AmbiguousCode, () => AmdDisplaySelector.Select(display, adlx));
    }

    [Fact]
    public void ContainedNamesMatchingTwoDisplaysFailClosedAsAmbiguous()
    {
        var display = Display("Samsung Odyssey G60SD", "SAM", "75C2", null);
        AdlxDisplayIdentity[] adlx = [new("G60SD", ""), new("Odyssey G60SD", "")];

        AssertCode(AmdDisplaySelector.AmbiguousCode, () => AmdDisplaySelector.Select(display, adlx));
    }

    [Fact]
    public void UnreadableFieldBlocksSingleMatchAndNeverConfirmsAMatch()
    {
        var display = Display("VG278", "AUS", "27A2", "JCLMQS152284");
        var edid = HexEdid("AUS", 0x27A2, asciiSerial: "JCLMQS152284", friendlyName: "VG278");

        // Another display's unreadable EDID blocks a positive serial match.
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => AmdDisplaySelector.Select(display, [new("VG278", edid), new("VG278", null)]));
        // Another display's unreadable or blank name blocks a positive name match.
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => AmdDisplaySelector.Select(display with { SerialNumber = null }, [new("VG278", ""), new(null, "")]));
        AssertCode(AmdDisplaySelector.AmbiguousCode, () => AmdDisplaySelector.Select(display with { SerialNumber = null }, [new("VG278", ""), new("  ", "")]));
        // Positive match survives an unreadable other field on the only display.
        Assert.Equal(0, AmdDisplaySelector.Select(display, [new(null, edid)]));
        Assert.Equal(0, AmdDisplaySelector.Select(display, [new("VG278", null)]));
    }

    [Fact]
    public void NoConfirmedMatchIsNotFound()
    {
        var display = Display("VG278", "AUS", "27A2", "JCLMQS152284");

        AssertCode(AmdDisplaySelector.NotFoundCode, () => AmdDisplaySelector.Select(display, []));
        AssertCode(AmdDisplaySelector.NotFoundCode, () => AmdDisplaySelector.Select(display, [new("Odyssey G60SD", "")]));
        AssertCode(AmdDisplaySelector.NotFoundCode, () => AmdDisplaySelector.Select(display, [new(null, null)]));
    }

    [Fact]
    public void TryParseEdidRejectsInvalidHeadersAndShortOrNonHexStrings()
    {
        Assert.Null(AmdDisplaySelector.TryParseEdid(null));
        Assert.Null(AmdDisplaySelector.TryParseEdid(""));
        Assert.Null(AmdDisplaySelector.TryParseEdid("Serial: JCLMQS152284"));
        Assert.Null(AmdDisplaySelector.TryParseEdid("00FFFFFFFFFFFF00"));
        Assert.Null(AmdDisplaySelector.TryParseEdid(new string('0', 256)));
    }

    private static DisplayDescriptor Display(string name, string? manufacturer, string? productCode, string? serial) =>
        HdrDisplaySafetyTests.Display(hdr: false, "amd") with
        {
            Name = name,
            Manufacturer = manufacturer,
            ProductCode = productCode,
            SerialNumber = serial
        };

    private static string HexEdid(
        string manufacturer,
        ushort productCode,
        string? asciiSerial = null,
        uint numericSerial = 0,
        string? friendlyName = null,
        int extensionBlocks = 0,
        bool spaced = false)
    {
        var bytes = new byte[128 * (1 + extensionBlocks)];
        bytes[1] = bytes[2] = bytes[3] = bytes[4] = bytes[5] = bytes[6] = 0xFF;
        var encodedManufacturer = checked((ushort)(
            ((manufacturer[0] - 'A' + 1) << 10) |
            ((manufacturer[1] - 'A' + 1) << 5) |
            (manufacturer[2] - 'A' + 1)));
        bytes[8] = (byte)(encodedManufacturer >> 8);
        bytes[9] = (byte)encodedManufacturer;
        BitConverter.GetBytes(productCode).CopyTo(bytes, 10);
        BitConverter.GetBytes(numericSerial).CopyTo(bytes, 12);
        var offset = 54;
        if (!string.IsNullOrEmpty(asciiSerial))
        {
            WriteDescriptor(bytes, offset, 0xFF, asciiSerial);
            offset += 18;
        }
        if (!string.IsNullOrEmpty(friendlyName))
        {
            WriteDescriptor(bytes, offset, 0xFC, friendlyName);
        }

        return spaced
            ? string.Join(' ', bytes.Select(b => b.ToString("X2")))
            : Convert.ToHexString(bytes);
    }

    private static void WriteDescriptor(byte[] edid, int offset, byte type, string value)
    {
        edid[offset + 3] = type;
        Encoding.ASCII.GetBytes(value.PadRight(13, ' ')).CopyTo(edid, offset + 5);
    }

    private static void AssertCode(string code, Func<int> select) =>
        Assert.Equal(code, Assert.Throws<DisplayOperationException>(() => select()).Code);
}
