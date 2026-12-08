using ChromaShift.DisplayService.Core;

namespace ChromaShift.DisplayService.Providers.Amd;

/// <summary>
/// What ADLX reports about one of its displays. A null field could not be read,
/// so that display may or may not be the one being looked up.
/// </summary>
internal sealed record AdlxDisplayIdentity(string? Name, string? Edid);

/// <summary>
/// Maps a Windows display to exactly one ADLX display, or fails closed (#124).
/// The caller reads every ADLX display's identity first, and selects before any
/// ADLX color read or write, so one display's state never stands in for another's.
/// </summary>
internal static class AmdDisplaySelector
{
    internal const string AmbiguousCode = "AMD_DISPLAY_AMBIGUOUS";
    internal const string NotFoundCode = "AMD_DISPLAY_NOT_FOUND";

    /// <summary>
    /// Returns the index of the one ADLX display that matches.
    /// 1. A usable Windows EDID serial (the physical-identity rule:
    ///    <see cref="PhysicalDisplayIdentity.IsReliableSerial"/>) selects the one
    ///    ADLX display whose EDID text contains it as a whole token.
    /// 2. Otherwise the monitor name selects, as before: equal, or contained in
    ///    the Windows name.
    /// A display whose name or EDID could not be read counts as a possible match,
    /// so it is never selected and it blocks a unique match. More than one
    /// possible match throws AMD_DISPLAY_AMBIGUOUS; none throws AMD_DISPLAY_NOT_FOUND.
    /// </summary>
    internal static int Select(string displayName, string? serialNumber, IReadOnlyList<AdlxDisplayIdentity> displays)
    {
        if (PhysicalDisplayIdentity.IsReliableSerial(serialNumber))
        {
            var serial = serialNumber!.Trim();
            var bySerial = Unique(displays, display => display.Edid is null ? null : ContainsToken(display.Edid, serial));
            if (bySerial.Selected is { } index) return index;
            if (bySerial.Ambiguous) throw Ambiguous(displayName);
        }

        var byName = Unique(displays, display => display.Name is null ? null : NameMatches(display.Name, displayName));
        if (byName.Selected is { } selected) return selected;
        if (byName.Ambiguous) throw Ambiguous(displayName);
        throw new DisplayOperationException(NotFoundCode, $"ADLX could not map {displayName} to an AMD display interface.");
    }

    private static bool NameMatches(string adlxName, string displayName) =>
        string.Equals(adlxName, displayName, StringComparison.OrdinalIgnoreCase)
        || (!string.IsNullOrWhiteSpace(adlxName) && displayName.Contains(adlxName, StringComparison.OrdinalIgnoreCase));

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

    private static DisplayOperationException Ambiguous(string displayName) => new(
        AmbiguousCode,
        $"ADLX matches more than one AMD display to {displayName}, so ChromaShift cannot tell which one to control. " +
        "AMD color controls stay off for this display.");
}
