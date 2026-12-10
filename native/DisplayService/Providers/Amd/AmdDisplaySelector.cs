using ChromaShift.DisplayService.Core;

namespace ChromaShift.DisplayService.Providers.Amd;

/// <summary>
/// What ADLX reports about one of its displays. A null field could not be read,
/// so that display may or may not be the one being looked up.
/// </summary>
internal sealed record AdlxDisplayIdentity(string? Name, string? Edid);

/// <summary>One endpoint of a Windows enumeration, as the selector compares it.</summary>
internal sealed record WindowsEndpoint(string Id, string PhysicalId, string Vendor, string? SerialNumber);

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
        WindowsEndpoint requested,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<WindowsEndpoint> resolvingTopology,
        Func<IReadOnlyList<WindowsEndpoint>?> readCurrentTopology)
    {
        var selection = Evaluate(displayName, requested, adlxDisplays, resolvingTopology, readCurrentTopology);
        return selection.Index ?? throw selection.Failure!;
    }

    /// <summary>
    /// The serial pass decides first, using only the enumeration that resolved
    /// the requested display. The name pass runs only when the serial pass found
    /// no match.
    /// </summary>
    /// <param name="requested">The requested display's endpoint, from the resolving enumeration.</param>
    /// <param name="resolvingTopology">The Windows enumeration that resolved the requested display.</param>
    /// <param name="readCurrentTopology">
    /// Reads the Windows enumeration again, called at most once and only by the
    /// name pass. Null means the read failed.
    /// </param>
    internal static AmdDisplaySelection Evaluate(
        string displayName,
        WindowsEndpoint requested,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<WindowsEndpoint> resolvingTopology,
        Func<IReadOnlyList<WindowsEndpoint>?> readCurrentTopology) =>
        SelectBySerial(displayName, requested, adlxDisplays, resolvingTopology)
        ?? SelectByName(displayName, requested, adlxDisplays, resolvingTopology, readCurrentTopology);

    /// <summary>
    /// A usable Windows EDID serial (<see cref="IsUsableSerial"/>) decides only
    /// when no other AMD-capable endpoint in the resolving enumeration reports
    /// it (<see cref="SharesSerial"/>); otherwise the pass is ambiguous and the
    /// name pass is not tried. It then selects the one ADLX display whose EDID
    /// text contains the serial as a whole token. Two such displays, or one plus
    /// a display whose EDID is unreadable, are ambiguous. Null when the pass does
    /// not decide: no usable serial, or no EDID carries it.
    /// </summary>
    internal static AmdDisplaySelection? SelectBySerial(
        string displayName,
        WindowsEndpoint requested,
        IReadOnlyList<AdlxDisplayIdentity> adlxDisplays,
        IReadOnlyList<WindowsEndpoint> resolvingTopology)
    {
        if (!IsUsableSerial(requested.SerialNumber)) return null;
        var serial = requested.SerialNumber!.Trim();
        if (resolvingTopology.Any(other => SharesSerial(other, requested, serial)))
        {
            return Failed(SerialPass, Ambiguous(displayName, "Another AMD display in Windows reports the same serial."));
        }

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
    /// Another endpoint ADLX could list under the same serial: any other
    /// AMD-vendor endpoint, whatever its physical ID, or an unknown-vendor
    /// endpoint of another physical display. The comparison is trimmed and
    /// case-insensitive.
    /// </summary>
    private static bool SharesSerial(WindowsEndpoint other, WindowsEndpoint requested, string serial) =>
        !string.Equals(other.Id, requested.Id, StringComparison.Ordinal)
        && string.Equals(other.SerialNumber?.Trim(), serial, StringComparison.OrdinalIgnoreCase)
        && (other.Vendor == "amd"
            || (other.Vendor == "unknown" && !string.Equals(other.PhysicalId, requested.PhysicalId, StringComparison.Ordinal)));

    /// <summary>
    /// A name can't prove identity when more than one AMD-capable display exists,
    /// so the name pass accepts a match only in a single-AMD-display world:
    /// - ADLX lists exactly one display, and its name equals, or is contained in,
    ///   the Windows name;
    /// - the Windows enumeration that resolved the requested display, and one
    ///   fresh enumeration, each read successfully, both pass
    ///   <see cref="IsSoleAmdDisplay"/>.
    /// No confirmed name match is not found; anything else that fails is ambiguous.
    /// </summary>
    internal static AmdDisplaySelection SelectByName(
        string displayName,
        WindowsEndpoint requested,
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
        if (!IsSoleAmdDisplay(resolvingTopology, requested))
        {
            return Failed(NamePass, Ambiguous(displayName, "Windows listed another AMD display, so a name match cannot identify it."));
        }
        var currentTopology = readCurrentTopology();
        if (currentTopology is null)
        {
            return Failed(NamePass, Ambiguous(displayName, "The Windows display list could not be read to confirm a name match."));
        }
        if (!IsSoleAmdDisplay(currentTopology, requested))
        {
            return Failed(NamePass, Ambiguous(displayName, "Windows no longer lists it as the only AMD display, so a name match cannot identify it."));
        }

        return new(0, NamePass, null);
    }

    /// <summary>
    /// The requested endpoint is the only AMD-capable display in the enumeration.
    /// AMD-vendor endpoints count one by one, so the requested endpoint must be
    /// the only one, even beside another endpoint with its physical ID: a physical
    /// ID hashes manufacturer and serial, which two panels can share. An
    /// unknown-vendor endpoint counts only with another physical ID, so the
    /// requested panel's own second connector, on an adapter Windows can't name,
    /// doesn't block. NVIDIA and Intel endpoints never count.
    /// </summary>
    internal static bool IsSoleAmdDisplay(IReadOnlyList<WindowsEndpoint> topology, WindowsEndpoint requested)
    {
        var amdEndpoints = topology.Where(endpoint => endpoint.Vendor == "amd").ToArray();
        return amdEndpoints.Length == 1
            && string.Equals(amdEndpoints[0].Id, requested.Id, StringComparison.Ordinal)
            && !topology.Any(endpoint => endpoint.Vendor == "unknown"
                && !string.Equals(endpoint.PhysicalId, requested.PhysicalId, StringComparison.Ordinal));
    }

    /// <summary>
    /// For diagnostics: AMD-vendor endpoints one by one, plus unknown-vendor
    /// physical displays that share no AMD-vendor endpoint's physical ID. A
    /// display that passes <see cref="IsSoleAmdDisplay"/> counts 1.
    /// </summary>
    internal static int CountAmdCapableDisplays(IReadOnlyList<WindowsEndpoint> topology)
    {
        var amdEndpoints = topology.Where(endpoint => endpoint.Vendor == "amd").ToArray();
        var amdPhysicalIds = amdEndpoints.Select(endpoint => endpoint.PhysicalId).ToHashSet(StringComparer.Ordinal);
        return amdEndpoints.Length + topology
            .Where(endpoint => endpoint.Vendor == "unknown" && !amdPhysicalIds.Contains(endpoint.PhysicalId))
            .Select(endpoint => endpoint.PhysicalId)
            .Distinct(StringComparer.Ordinal)
            .Count();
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

    private static AmdDisplaySelection Failed(string pass, DisplayOperationException failure) => new(null, pass, failure);

    private static DisplayOperationException Ambiguous(string displayName, string detail) => new(
        AmbiguousCode,
        $"ChromaShift cannot confirm which AMD display is {displayName}. {detail} AMD color controls stay off for this display.");
}
