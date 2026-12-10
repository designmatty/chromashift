using ChromaShift.DisplayService.Core;

namespace ChromaShift.DisplayService.Providers.Amd;

/// <summary>
/// What ADLX reports about one of its displays. A null field could not be read,
/// so that display may or may not be the one being looked up.
/// </summary>
internal sealed record AdlxDisplayIdentity(string? Name, string? Edid);

/// <summary>One endpoint of a Windows enumeration, as the name pass counts it.</summary>
internal sealed record WindowsEndpoint(string PhysicalId, string Vendor);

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
        string physicalId,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<WindowsEndpoint> resolvingTopology,
        Func<IReadOnlyList<WindowsEndpoint>?> readCurrentTopology)
    {
        var selection = Evaluate(displayName, serialNumber, physicalId, adlxDisplays, resolvingTopology, readCurrentTopology);
        return selection.Index ?? throw selection.Failure!;
    }

    /// <summary>
    /// The serial pass decides first, without any Windows list. The name pass runs
    /// only when the serial pass found no match.
    /// </summary>
    /// <param name="resolvingTopology">The Windows enumeration that resolved the requested display.</param>
    /// <param name="readCurrentTopology">
    /// Reads the Windows enumeration again, called at most once and only by the
    /// name pass. Null means the read failed.
    /// </param>
    internal static AmdDisplaySelection Evaluate(
        string displayName,
        string? serialNumber,
        string physicalId,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<WindowsEndpoint> resolvingTopology,
        Func<IReadOnlyList<WindowsEndpoint>?> readCurrentTopology) =>
        SelectBySerial(displayName, serialNumber, adlxDisplays)
        ?? SelectByName(displayName, physicalId, adlxDisplays, resolvingTopology, readCurrentTopology);

    /// <summary>
    /// A usable Windows EDID serial (<see cref="IsUsableSerial"/>) selects the one
    /// ADLX display whose EDID text contains it as a whole token. Two such
    /// displays, or one plus a display whose EDID is unreadable, are ambiguous.
    /// Null when the pass does not decide: no usable serial, or no EDID carries it.
    /// </summary>
    internal static AmdDisplaySelection? SelectBySerial(
        string displayName,
        string? serialNumber,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays)
    {
        if (!IsUsableSerial(serialNumber)) return null;
        var serial = serialNumber!.Trim();
        var matches = 0;
        var unknown = 0;
        int? match = null;
        for (var index = 0; index < adlxDisplays.Count; index++)
        {
            var edid = adlxDisplays[index].Edid;
            if (edid is null)
            {
                unknown++;
            }
            else if (ContainsToken(edid, serial))
            {
                matches++;
                match = index;
            }
        }

        if (matches == 0) return null;
        if (matches == 1 && unknown == 0) return new(match, SerialPass, null);
        return Failed(SerialPass, Ambiguous(displayName, "More than one ADLX display may carry its serial."));
    }

    /// <summary>
    /// A name can't prove identity when more than one AMD-capable display exists,
    /// so the name pass accepts a match only in a single-AMD-display world:
    /// - ADLX lists exactly one display, and its name equals, or is contained in,
    ///   the Windows name;
    /// - the Windows enumeration that resolved the requested display, and one
    ///   fresh enumeration, each read successfully, both show it as the only
    ///   AMD-capable physical display (<see cref="IsSoleAmdDisplay"/>).
    /// No confirmed name match is not found; anything else that fails is ambiguous.
    /// </summary>
    internal static AmdDisplaySelection SelectByName(
        string displayName,
        string physicalId,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<WindowsEndpoint> resolvingTopology,
        Func<IReadOnlyList<WindowsEndpoint>?> readCurrentTopology)
    {
        if (!adlxDisplays.Any(display => display.Name is not null && NameMatches(display.Name, displayName)))
        {
            return Failed(NamePass, new DisplayOperationException(
                NotFoundCode, $"ADLX could not map {displayName} to an AMD display interface."));
        }
        if (adlxDisplays.Count != 1)
        {
            return Failed(NamePass, Ambiguous(displayName, "ADLX lists more than one display, so a name match cannot identify it."));
        }
        if (!IsSoleAmdDisplay(resolvingTopology, physicalId))
        {
            return Failed(NamePass, Ambiguous(displayName, "Windows listed another AMD display, so a name match cannot identify it."));
        }
        var currentTopology = readCurrentTopology();
        if (currentTopology is null)
        {
            return Failed(NamePass, Ambiguous(displayName, "The Windows display list could not be read to confirm a name match."));
        }
        if (!IsSoleAmdDisplay(currentTopology, physicalId))
        {
            return Failed(NamePass, Ambiguous(displayName, "Windows no longer lists it as the only AMD display, so a name match cannot identify it."));
        }

        return new(0, NamePass, null);
    }

    /// <summary>
    /// The AMD-capable endpoints, grouped by stable physical ID, are exactly the
    /// requested display. AMD and unknown-vendor endpoints count; NVIDIA and
    /// Intel endpoints don't. Endpoints of one panel share its physical ID.
    /// </summary>
    internal static bool IsSoleAmdDisplay(IReadOnlyList<WindowsEndpoint> topology, string physicalId)
    {
        var amdDisplays = AmdPhysicalDisplays(topology);
        return amdDisplays.Count == 1 && amdDisplays.Contains(physicalId);
    }

    internal static IReadOnlySet<string> AmdPhysicalDisplays(IReadOnlyList<WindowsEndpoint> topology) =>
        topology
            .Where(endpoint => endpoint.Vendor is "amd" or "unknown")
            .Select(endpoint => endpoint.PhysicalId)
            .ToHashSet(StringComparer.Ordinal);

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

    private static AmdDisplaySelection Failed(string pass, DisplayOperationException failure) => new(null, pass, failure);

    private static DisplayOperationException Ambiguous(string displayName, string detail) => new(
        AmbiguousCode,
        $"ChromaShift cannot confirm which AMD display is {displayName}. {detail} AMD color controls stay off for this display.");
}
