using System.Text.Json.Nodes;
using ChromaShift.DisplayService.Core;

namespace ChromaShift.DisplayService.Providers.Amd;

/// <summary>
/// What the name pass saw of Windows. <see cref="CurrentWindowsList"/> is
/// "notRead" when the serial pass decided or the name pass stopped earlier,
/// "unreadable" when the fresh read failed, or "read".
/// </summary>
internal sealed record AmdSelectionTopology(
    int AmdDisplaysWhenResolved,
    string CurrentWindowsList,
    int? AmdDisplaysNow);

/// <summary>
/// The diagnostic entry for one ADLX display lookup (#124). It records which pass
/// decided and the inputs the passes used, so a lookup on real hardware can be
/// explained from main.jsonl. It carries no EDID content, no serial and no raw
/// ADLX name: only read status, match flags, each EDID's form and length, and
/// how the Windows serial occurs in it.
/// </summary>
internal static class AmdDisplaySelectionLog
{
    internal static JsonObject Create(
        DisplayDescriptor display,
        IReadOnlyList<AdlxDisplayIdentity> identities,
        AmdSelectionTopology topology,
        AmdDisplaySelection selection)
    {
        var serial = AmdDisplaySelector.IsUsableSerial(display.SerialNumber) ? display.SerialNumber!.Trim() : null;
        var adlxDisplays = new JsonArray();
        foreach (var identity in identities)
        {
            var entry = new JsonObject
            {
                ["nameReadable"] = identity.Name is not null,
                ["nameMatch"] = identity.Name is not null && AmdDisplaySelector.NameMatches(identity.Name, display.Name),
                ["edid"] = EdidForm(identity.Edid),
                ["edidLength"] = identity.Edid?.Length
            };
            if (serial is not null && identity.Edid is not null) AddSerialOccurrence(entry, identity.Edid, serial);
            adlxDisplays.Add((JsonNode?)entry);
        }

        return new JsonObject
        {
            ["level"] = selection.Failure is null ? "information" : "warning",
            ["eventName"] = selection.Failure is null ? "AmdDisplaySelected" : "AmdDisplaySelectionFailed",
            ["displayId"] = display.Id,
            ["displayName"] = display.Name,
            ["pass"] = selection.Pass,
            ["selectedIndex"] = selection.Index,
            ["code"] = selection.Failure?.Code,
            ["reason"] = selection.Failure?.Message,
            ["serialUsable"] = serial is not null,
            ["adlxDisplayCount"] = identities.Count,
            ["amdDisplaysWhenResolved"] = topology.AmdDisplaysWhenResolved,
            ["currentWindowsList"] = topology.CurrentWindowsList,
            ["amdDisplaysNow"] = topology.AmdDisplaysNow,
            ["adlxDisplays"] = adlxDisplays
        };
    }

    /// <summary>
    /// The deduplication key: the entry without positions. ADLX may return the
    /// same displays in a different order, which changes neither the decision
    /// nor the per-display facts.
    /// </summary>
    internal static string Signature(JsonObject entry)
    {
        var canonical = entry.DeepClone().AsObject();
        canonical.Remove("selectedIndex");
        if (canonical["adlxDisplays"] is JsonArray displays)
        {
            var ordered = displays
                .Select(display => display?.ToJsonString() ?? "null")
                .Order(StringComparer.Ordinal)
                .Select(json => JsonNode.Parse(json))
                .ToArray();
            canonical["adlxDisplays"] = new JsonArray(ordered);
        }

        return canonical.ToJsonString();
    }

    /// <summary>"unreadable", "empty", "hex" (hex digits and whitespace only), or "text".</summary>
    private static string EdidForm(string? edid) =>
        edid is null ? "unreadable"
        : string.IsNullOrWhiteSpace(edid) ? "empty"
        : edid.All(character => char.IsAsciiHexDigit(character) || char.IsWhiteSpace(character)) ? "hex"
        : "text";

    /// <summary>
    /// "serial" is "token", "embedded" (only next to a letter or digit), or
    /// "absent". For the first occurrence, "serialBefore" and "serialAfter" give
    /// the neighboring character's class, never the character itself.
    /// </summary>
    private static void AddSerialOccurrence(JsonObject entry, string edid, string serial)
    {
        var start = edid.IndexOf(serial, StringComparison.OrdinalIgnoreCase);
        entry["serial"] = AmdDisplaySelector.ContainsToken(edid, serial) ? "token" : start >= 0 ? "embedded" : "absent";
        if (start < 0) return;
        var end = start + serial.Length;
        entry["serialBefore"] = start == 0 ? "edge" : CharacterClass(edid[start - 1]);
        entry["serialAfter"] = end == edid.Length ? "edge" : CharacterClass(edid[end]);
    }

    private static string CharacterClass(char character) =>
        char.IsLetter(character) ? "letter"
        : char.IsDigit(character) ? "digit"
        : char.IsWhiteSpace(character) ? "whitespace"
        : char.IsControl(character) ? "control"
        : "punctuation";
}
