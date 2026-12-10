using ChromaShift.DisplayService.Core;
using ChromaShift.DisplayService.Services;

namespace ChromaShift.DisplayService.Providers.Amd;

/// <summary>
/// Name and EDID reported by one <c>IADLXDisplay</c>. A null field could not be
/// read, so that display may or may not match the requested display.
/// </summary>
internal sealed record AdlxDisplayIdentity(string? Name, string? Edid);

/// <summary>
/// Maps a Windows <see cref="DisplayDescriptor"/> to exactly one ADLX display,
/// or fails closed with <see cref="AmbiguousCode"/> / <see cref="NotFoundCode"/>
/// before any ADLX color state is read or written (#124).
/// </summary>
internal static class AmdDisplaySelector
{
    internal const string AmbiguousCode = "AMD_DISPLAY_AMBIGUOUS";
    internal const string NotFoundCode = "AMD_DISPLAY_NOT_FOUND";

    /// <summary>
    /// Selects the single ADLX display index that matches <paramref name="display"/>:
    /// 1. Reliable EDID serial pass (parsing hex-encoded raw EDID blocks with
    ///    <see cref="DisplayRegistry.ParseMonitorEdid"/>, or matching a whole token
    ///    in non-hex EDID text).
    /// 2. Unique name fallback, excluding any ADLX display whose parsed EDID
    ///    proves a different manufacturer, product code, or reliable serial.
    /// An unreadable field never confirms a match and blocks a single positive match.
    /// </summary>
    internal static int Select(DisplayDescriptor display, IReadOnlyList<AdlxDisplayIdentity> adlxDisplays)
    {
        var parsedEdids = new DisplayRegistry.MonitorEdid?[adlxDisplays.Count];
        for (var index = 0; index < adlxDisplays.Count; index++)
        {
            parsedEdids[index] = TryParseEdid(adlxDisplays[index].Edid);
        }

        if (SelectBySerial(display, adlxDisplays, parsedEdids) is { } serialMatch)
        {
            return serialMatch;
        }

        return SelectByName(display, adlxDisplays, parsedEdids);
    }

    private static int? SelectBySerial(
        DisplayDescriptor display,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<DisplayRegistry.MonitorEdid?> parsedEdids)
    {
        if (!PhysicalDisplayIdentity.IsReliableSerial(display.SerialNumber)) return null;
        var serial = display.SerialNumber!.Trim();

        var matches = 0;
        var unreadable = 0;
        var matchIndex = -1;
        for (var index = 0; index < adlxDisplays.Count; index++)
        {
            var rawEdid = adlxDisplays[index].Edid;
            if (rawEdid is null)
            {
                unreadable++;
                continue;
            }

            bool matched;
            if (parsedEdids[index] is { } parsed)
            {
                matched = string.Equals(parsed.SerialNumber.Trim(), serial, StringComparison.OrdinalIgnoreCase)
                    && !ConflictsWithDescriptor(parsed, display);
            }
            else
            {
                matched = ContainsToken(rawEdid, serial);
            }

            if (matched)
            {
                matches++;
                matchIndex = index;
            }
        }

        if (matches == 0) return null;
        if (matches == 1 && unreadable == 0) return matchIndex;
        throw Ambiguous(display.Name, "More than one ADLX display may carry its EDID serial.");
    }

    private static int SelectByName(
        DisplayDescriptor display,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<DisplayRegistry.MonitorEdid?> parsedEdids)
    {
        var matches = 0;
        var unreadable = 0;
        var matchIndex = -1;

        for (var index = 0; index < adlxDisplays.Count; index++)
        {
            var parsed = parsedEdids[index];
            if (parsed is not null && ConflictsWithDescriptor(parsed, display))
            {
                continue;
            }

            var adlxName = string.IsNullOrWhiteSpace(adlxDisplays[index].Name)
                ? null
                : adlxDisplays[index].Name!.Trim();
            var edidName = parsed is not null && !string.IsNullOrWhiteSpace(parsed.FriendlyName)
                ? parsed.FriendlyName
                : null;
            if (adlxName is null && edidName is null)
            {
                unreadable++;
                continue;
            }

            if ((adlxName is not null && NameMatches(adlxName, display.Name))
                || (edidName is not null && NameMatches(edidName, display.Name)))
            {
                matches++;
                matchIndex = index;
            }
        }

        if (matches == 0)
        {
            throw new DisplayOperationException(
                NotFoundCode,
                $"ADLX could not map {display.Name} to an AMD display interface.");
        }

        if (matches == 1 && unreadable == 0) return matchIndex;
        throw Ambiguous(display.Name, "More than one ADLX display may match its name.");
    }

    /// <summary>
    /// Decodes a hex-encoded raw VESA EDID string (at least 128 bytes with the
    /// standard <c>00 FF FF FF FF FF FF 00</c> header) using the same parser
    /// Windows uses in <see cref="DisplayRegistry"/>.
    /// </summary>
    internal static DisplayRegistry.MonitorEdid? TryParseEdid(string? edid)
    {
        if (string.IsNullOrWhiteSpace(edid)) return null;
        var compact = string.Concat(edid.Where(character => !char.IsWhiteSpace(character)));
        if (compact.Length < 256 || (compact.Length & 1) != 0 || !compact.All(char.IsAsciiHexDigit))
        {
            return null;
        }

        var bytes = Convert.FromHexString(compact);
        if (bytes[0] != 0x00 || bytes[1] != 0xFF || bytes[2] != 0xFF || bytes[3] != 0xFF ||
            bytes[4] != 0xFF || bytes[5] != 0xFF || bytes[6] != 0xFF || bytes[7] != 0x00)
        {
            return null;
        }

        return DisplayRegistry.ParseMonitorEdid(bytes);
    }

    private static bool ConflictsWithDescriptor(DisplayRegistry.MonitorEdid edid, DisplayDescriptor display) =>
        ManufacturerConflicts(edid.Manufacturer, display.Manufacturer)
        || ProductCodeConflicts(edid.ProductCode, display.ProductCode)
        || SerialConflicts(edid.SerialNumber, display.SerialNumber);

    private static bool ManufacturerConflicts(string adlxManufacturer, string? windowsManufacturer) =>
        !string.IsNullOrWhiteSpace(windowsManufacturer)
        && windowsManufacturer.Trim() is { Length: 3 } trimmed
        && trimmed.All(char.IsAsciiLetter)
        && !string.Equals(adlxManufacturer, trimmed, StringComparison.OrdinalIgnoreCase);

    private static bool ProductCodeConflicts(string adlxProductCode, string? windowsProductCode) =>
        !string.IsNullOrWhiteSpace(windowsProductCode)
        && !string.Equals(windowsProductCode.Trim(), "0000", StringComparison.Ordinal)
        && !string.Equals(adlxProductCode, "0000", StringComparison.Ordinal)
        && !string.Equals(adlxProductCode, windowsProductCode.Trim(), StringComparison.OrdinalIgnoreCase);

    private static bool SerialConflicts(string adlxSerial, string? windowsSerial) =>
        PhysicalDisplayIdentity.IsReliableSerial(windowsSerial)
        && PhysicalDisplayIdentity.IsReliableSerial(adlxSerial)
        && !string.Equals(adlxSerial.Trim(), windowsSerial!.Trim(), StringComparison.OrdinalIgnoreCase);

    internal static bool NameMatches(string adlxName, string windowsName) =>
        string.Equals(adlxName, windowsName, StringComparison.OrdinalIgnoreCase)
        || (!string.IsNullOrWhiteSpace(adlxName) && windowsName.Contains(adlxName, StringComparison.OrdinalIgnoreCase));

    /// <summary>
    /// Whole-token match for non-hex EDID text: prevents a shorter serial from
    /// matching inside a longer one or inside raw hex bytes.
    /// </summary>
    internal static bool ContainsToken(string text, string token)
    {
        for (var start = text.IndexOf(token, StringComparison.OrdinalIgnoreCase);
             start >= 0;
             start = text.IndexOf(token, start + 1, StringComparison.OrdinalIgnoreCase))
        {
            var end = start + token.Length;
            if ((start == 0 || !char.IsLetterOrDigit(text[start - 1]))
                && (end == text.Length || !char.IsLetterOrDigit(text[end])))
            {
                return true;
            }
        }

        return false;
    }

    private static DisplayOperationException Ambiguous(string displayName, string detail) => new(
        AmbiguousCode,
        $"ChromaShift cannot confirm which AMD display is {displayName}. {detail} AMD color controls stay off for this display.");
}
