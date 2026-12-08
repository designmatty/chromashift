using ChromaShift.DisplayService.Core;

namespace ChromaShift.DisplayService.Providers.Amd;

/// <summary>
/// What ADLX reports about one of its displays. A null field could not be read,
/// so that display may or may not be the one being looked up.
/// </summary>
internal sealed record AdlxDisplayIdentity(string? Name, string? Edid);

/// <summary>
/// Another display in the current Windows enumeration that ADLX may also list:
/// AMD-driven or of unknown vendor, and a different physical display from the
/// one being looked up. Endpoints of the same physical display are excluded.
/// </summary>
internal sealed record WindowsDisplayIdentity(string Name, string? SerialNumber);

/// <summary>
/// The selected ADLX index, or the failure. <see cref="Pass"/> is the pass that
/// decided: <see cref="AmdDisplaySelector.SerialPass"/> or <see cref="AmdDisplaySelector.NamePass"/>.
/// </summary>
internal sealed record AmdDisplaySelection(int? Index, string Pass, DisplayOperationException? Failure);

/// <summary>
/// Maps a Windows display to exactly one ADLX display, or fails closed (#124).
/// The caller reads every ADLX display's identity first, and selects before any
/// ADLX color read or write, so one display's state never stands in for another's.
/// </summary>
internal static class AmdDisplaySelector
{
    internal const string AmbiguousCode = "AMD_DISPLAY_AMBIGUOUS";
    internal const string NotFoundCode = "AMD_DISPLAY_NOT_FOUND";
    internal const string SerialPass = "serial";
    internal const string NamePass = "name";

    /// <summary>Returns the selected ADLX index, or throws the selection failure.</summary>
    internal static int Select(
        string displayName,
        string? serialNumber,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<WindowsDisplayIdentity>? otherWindowsDisplays)
    {
        var selection = Evaluate(displayName, serialNumber, adlxDisplays, otherWindowsDisplays);
        return selection.Index ?? throw selection.Failure!;
    }

    /// <summary>
    /// 1. Serial pass. A usable Windows EDID serial (<see cref="IsUsableSerial"/>)
    ///    selects the one ADLX display whose EDID text contains it as a whole token.
    ///    Two such displays, or one plus a display whose EDID is unreadable, are
    ///    ambiguous. No such display continues to the name pass.
    /// 2. Name pass. The ADLX name must equal, or be contained in, the Windows
    ///    name. Two such displays, or one plus a display whose name is unreadable,
    ///    are ambiguous; none is not found. One match is accepted only when the
    ///    Windows list was read, no other display in it also matches that ADLX
    ///    name, and the ADLX display's EDID does not carry another display's usable
    ///    serial. Windows and ADLX are enumerated separately, so a name match alone
    ///    could belong to a display that ADLX briefly omits.
    /// An unreadable field never confirms a match. It only blocks one in its own pass.
    /// </summary>
    /// <param name="otherWindowsDisplays">
    /// Null when the Windows list could not be read; the name pass then fails closed.
    /// </param>
    internal static AmdDisplaySelection Evaluate(
        string displayName,
        string? serialNumber,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<WindowsDisplayIdentity>? otherWindowsDisplays)
    {
        if (IsUsableSerial(serialNumber))
        {
            var serial = serialNumber!.Trim();
            var bySerial = Unique(adlxDisplays, display => display.Edid is null ? null : ContainsToken(display.Edid, serial));
            if (bySerial.Selected is { } index) return new(index, SerialPass, null);
            if (bySerial.Ambiguous)
            {
                return Failed(SerialPass, Ambiguous(displayName, "More than one ADLX display may carry its serial."));
            }
        }

        var byName = Unique(adlxDisplays, display => display.Name is null ? null : NameMatches(display.Name, displayName));
        if (byName.Ambiguous)
        {
            return Failed(NamePass, Ambiguous(displayName, "More than one ADLX display may match its name."));
        }
        if (byName.Selected is not { } selected)
        {
            return Failed(NamePass, new DisplayOperationException(
                NotFoundCode, $"ADLX could not map {displayName} to an AMD display interface."));
        }

        var candidate = adlxDisplays[selected];
        if (otherWindowsDisplays is null)
        {
            return Failed(NamePass, Ambiguous(displayName, "The Windows display list could not be read to confirm its name match."));
        }
        if (otherWindowsDisplays.Any(other => NameMatches(candidate.Name!, other.Name)))
        {
            return Failed(NamePass, Ambiguous(displayName, "Another AMD display in Windows matches the same ADLX name."));
        }
        if (candidate.Edid is { } edid && otherWindowsDisplays.Any(other =>
                IsUsableSerial(other.SerialNumber) && ContainsToken(edid, other.SerialNumber!.Trim())))
        {
            return Failed(NamePass, Ambiguous(displayName, "The matching ADLX display carries another AMD display's serial."));
        }

        return new(selected, NamePass, null);
    }

    /// <summary>The physical-identity rule: at least four characters, not all zeros, not a placeholder.</summary>
    internal static bool IsUsableSerial(string? serialNumber) => PhysicalDisplayIdentity.IsReliableSerial(serialNumber);

    internal static bool NameMatches(string adlxName, string windowsName) =>
        string.Equals(adlxName, windowsName, StringComparison.OrdinalIgnoreCase)
        || (!string.IsNullOrWhiteSpace(adlxName) && windowsName.Contains(adlxName, StringComparison.OrdinalIgnoreCase));

    /// <summary>
    /// A whole-token match: the serial may not run on into a letter or digit. A
    /// shorter serial then cannot match inside a longer one, and a numeric
    /// serial cannot match by chance inside hex-encoded EDID bytes.
    /// </summary>
    internal static bool ContainsToken(string text, string token)
    {
        for (var start = text.IndexOf(token, StringComparison.OrdinalIgnoreCase);
             start >= 0;
             start = text.IndexOf(token, start + 1, StringComparison.OrdinalIgnoreCase))
        {
            var end = start + token.Length;
            if ((start == 0 || !char.IsLetterOrDigit(text[start - 1])) &&
                (end == text.Length || !char.IsLetterOrDigit(text[end])))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// <paramref name="matches"/> returns true, false, or null when the field
    /// was unreadable. Selected only with one confirmed match and no unknowns;
    /// ambiguous with two confirmed matches, or one plus an unknown.
    /// </summary>
    private static (int? Selected, bool Ambiguous) Unique(
        IReadOnlyList<AdlxDisplayIdentity> displays,
        Func<AdlxDisplayIdentity, bool?> matches)
    {
        int? match = null;
        var matchCount = 0;
        var unknownCount = 0;
        for (var index = 0; index < displays.Count; index++)
        {
            switch (matches(displays[index]))
            {
                case true:
                    match = index;
                    matchCount++;
                    break;
                case null:
                    unknownCount++;
                    break;
            }
        }

        if (matchCount == 1 && unknownCount == 0) return (match, false);
        return (null, matchCount > 1 || (matchCount == 1 && unknownCount > 0));
    }

    private static AmdDisplaySelection Failed(string pass, DisplayOperationException failure) => new(null, pass, failure);

    private static DisplayOperationException Ambiguous(string displayName, string detail) => new(
        AmbiguousCode,
        $"ChromaShift cannot confirm which AMD display is {displayName}. {detail} AMD color controls stay off for this display.");
}
