using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using ChromaShift.DisplayService.Core;
using ChromaShift.DisplayService.Providers.Amd;
using ChromaShift.DisplayService.Providers.Nvidia;
using ChromaShift.DisplayService.Providers.Windows;
using ChromaShift.DisplayService.Services;
using ChromaShift.DisplayService.Tests.Services;
using Xunit;

namespace ChromaShift.DisplayService.Tests.Providers;

/// <summary>
/// Drives the production AmdAdlxProvider lookup through a synthetic ADLX vtable
/// (#124). No ADLX runtime, display or driver is touched.
/// </summary>
public sealed class AmdAdlxProviderLookupTests
{
    private static readonly DisplayDescriptor First =
        HdrDisplaySafetyTests.Display(hdr: false, "amd") with { SerialNumber = "FIRST123" };
    private static readonly DisplayDescriptor Second =
        First with { Id = "display:other", PhysicalId = "display:other", SerialNumber = "OTHER456" };

    [Fact]
    public void APeerThatLeavesWindowsBetweenReadsCannotLetANameMatchRestoreAnotherPanel()
    {
        // The manager resolves First while Windows lists both same-model panels.
        // ADLX lists only Second, and Windows then lists only First.
        var registry = new SequenceRegistry([First, Second]);
        using var adlx = new FakeAdlx(registry.List, (First.Name, "Serial: OTHER456"));
        var baselines = Manager(registry, adlx);
        baselines.Capture(First.Id);
        registry.Upcoming.Enqueue([First, Second]);
        registry.Current = [First];

        var error = Assert.Throws<DisplayOperationException>(() => baselines.Restore(First.Id));

        Assert.Equal("BASELINE_RESTORE_FAILED", error.Code);
        Assert.Contains("Windows listed another AMD display", error.Message);
        Assert.Empty(adlx.CustomColorRequests);
        Assert.Equal(70, adlx.Brightness[0]);
        Assert.True(baselines.HasBaseline(First.Id));
    }

    [Fact]
    public void AnUnknownVendorPeerWithAFallbackNameAndNoSerialRefusesTheNameMatch()
    {
        // Windows could not resolve the peer's adapter or monitor name, so it has
        // the unknown vendor, its device path as its name, and no serial.
        var peer = Second with
        {
            Name = @"\\?\DISPLAY#ABC1234#5&1a2b3c&0&UID4352#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}",
            SerialNumber = null,
            Adapter = Second.Adapter with { Name = "Unknown adapter", Vendor = "unknown" }
        };
        var registry = new SequenceRegistry([First, peer]);
        using var adlx = new FakeAdlx(registry.List, (First.Name, "Serial: OTHER456"));
        var baselines = Manager(registry, adlx);
        baselines.Capture(First.Id);

        Assert.Equal("BASELINE_RESTORE_FAILED", Assert.Throws<DisplayOperationException>(() => baselines.Restore(First.Id)).Code);
        var result = baselines.RestoreAll()["displays"]![0]!;
        Assert.False(result["restored"]!.GetValue<bool>());
        Assert.Equal("BASELINE_RESTORE_FAILED", result["code"]!.GetValue<string>());

        Assert.Empty(adlx.CustomColorRequests);
        Assert.Equal(70, adlx.Brightness[0]);
        Assert.True(baselines.HasBaseline(First.Id));
    }

    [Fact]
    public void ASerialRestoreReadsWindowsOnlyToResolveTheDisplay()
    {
        var registry = new SequenceRegistry([First, Second]);
        using var adlx = new FakeAdlx(registry.List, (First.Name, "Serial: FIRST123"), (Second.Name, "Serial: OTHER456"));
        var baselines = Manager(registry, adlx);
        baselines.Capture(First.Id);
        // The manager's read succeeds; any later read throws.
        registry.Upcoming.Enqueue([First, Second]);
        registry.Fail = true;
        var readsBefore = registry.Reads;

        var result = baselines.Restore(First.Id);

        Assert.True(result["restored"]!.GetValue<bool>());
        Assert.Equal(1, registry.Reads - readsBefore);
        Assert.Equal([0], adlx.CustomColorRequests);
        Assert.Equal(20, adlx.Brightness[0]);
        Assert.Equal(70, adlx.Brightness[1]);
        Assert.False(baselines.HasBaseline(First.Id));
    }

    [Fact]
    public void ANameMatchFailsClosedWhenWindowsCannotBeReadAgainAndRetriesOnceItCan()
    {
        var registry = new SequenceRegistry([First]);
        using var adlx = new FakeAdlx(registry.List, (First.Name, ""));
        var baselines = Manager(registry, adlx);
        baselines.Capture(First.Id);
        registry.Upcoming.Enqueue([First]);
        registry.Fail = true;

        var error = Assert.Throws<DisplayOperationException>(() => baselines.Restore(First.Id));
        Assert.Equal("BASELINE_RESTORE_FAILED", error.Code);
        Assert.Contains("could not be read", error.Message);
        Assert.Empty(adlx.CustomColorRequests);
        Assert.True(baselines.HasBaseline(First.Id));

        registry.Fail = false;
        Assert.True(baselines.Restore(First.Id)["restored"]!.GetValue<bool>());
        Assert.Equal([0], adlx.CustomColorRequests);
        Assert.Equal(20, adlx.Brightness[0]);
    }

    [Fact]
    public void TwoAmdCapablePhysicalDisplaysWithoutASerialMatchFailClosed()
    {
        var vg278 = Endpoint("display:vg278", "AUS", "JCLMQS152284", "VG278", "amd");
        var g60sd = Endpoint("display:g60sd", "SAM", "HNAY301023", "Odyssey G60SD", "amd");
        IReadOnlyList<DisplayDescriptor> windows = [vg278, g60sd];

        // ADLX lists both, without the serials in their EDID text.
        using (var adlx = new FakeAdlx(() => windows, ("VG278", ""), ("Odyssey G60SD", "")))
        {
            var state = adlx.Provider.GetState(vg278, windows);
            Assert.False(state.Brightness.Supported);
            Assert.Contains("ADLX lists more than one display", state.Brightness.Reason);
            Assert.Equal("AMD_DISPLAY_AMBIGUOUS", Assert.Throws<DisplayOperationException>(() =>
                adlx.Provider.Restore(vg278, windows, CapturedAmd.Original)).Code);
            Assert.Empty(adlx.CustomColorRequests);
        }

        // ADLX lists only one of them.
        using (var adlx = new FakeAdlx(() => windows, ("VG278", "")))
        {
            Assert.Equal("AMD_DISPLAY_AMBIGUOUS", Assert.Throws<DisplayOperationException>(() =>
                adlx.Provider.Restore(vg278, windows, CapturedAmd.Original)).Code);
            Assert.Empty(adlx.CustomColorRequests);
        }
    }

    [Theory]
    [InlineData(null, 1)]
    [InlineData("", 1)]
    [InlineData("Serial: JCLMQS152284\n", 0)]
    public void TheVg278SdrSetupSelectsItsAdlxDisplay(string? edid, int windowsReads)
    {
        // #119: the VG278 on the integrated Radeon over HDMI, the G60SD on the RTX 5090.
        var vg278 = Endpoint("display:vg278-hdmi", "AUS", "JCLMQS152284", "VG278", "amd");
        var g60sdDisplayPort = Endpoint("display:g60sd-dp", "SAM", "HNAY301023", "Odyssey G60SD", "nvidia");
        var registry = new SequenceRegistry([vg278, g60sdDisplayPort]);
        using var adlx = new FakeAdlx(registry.List, ("VG278", edid));

        adlx.Provider.Restore(vg278, registry.Current, CapturedAmd.Original);

        Assert.Equal([0], adlx.CustomColorRequests);
        Assert.Equal(20, adlx.Brightness[0]);
        Assert.Equal(windowsReads, registry.Reads);
    }

    [Theory]
    [InlineData("nvidia", null, 1)]
    [InlineData("unknown", null, 1)]
    [InlineData("nvidia", "Serial: HNAY301023\n", 0)]
    [InlineData("unknown", "Serial: HNAY301023\n", 0)]
    public void TheG60sdHdrSetupSelectsItsAdlxDisplayBesideItsOwnDisplayPortEndpoint(
        string displayPortVendor,
        string? edid,
        int windowsReads)
    {
        // #122: the G60SD over HDMI on the integrated Radeon with HDR on. Its DP
        // endpoint has a different product code but the same physical ID.
        var hdmi = Endpoint("display:g60sd-hdmi", "SAM", "HNAY301023", "Odyssey G60SD", "amd") with { Hdr = true };
        var displayPort = Endpoint("display:g60sd-dp", "SAM", "HNAY301023", "Odyssey G60SD", displayPortVendor);
        var vg278 = Endpoint("display:vg278-dp", "AUS", "JCLMQS152284", "VG278", "nvidia");
        Assert.Equal(hdmi.PhysicalId, displayPort.PhysicalId);
        var registry = new SequenceRegistry([hdmi, displayPort, vg278]);
        using var adlx = new FakeAdlx(registry.List, ("Odyssey G60SD", edid));

        // The DP endpoint reports the same serial, but it is the same panel.
        adlx.Provider.Restore(hdmi, registry.Current, CapturedAmd.Original);

        Assert.Equal([0], adlx.CustomColorRequests);
        Assert.Equal(20, adlx.Brightness[0]);
        Assert.Equal(windowsReads, registry.Reads);
    }

    [Fact]
    public void ASerialSharedAcrossManufacturersCannotLetTheSerialPassRestoreAnotherPanel()
    {
        // #124 re-review 2, P2-1. Two different panels report the same usable EDID
        // serial (the numeric 0x01010101). Different manufacturers, so different
        // physical IDs.
        var a = Endpoint("display:a", "AAA", "16843009", "Alpha 27", "amd");
        var b = Endpoint("display:b", "BBB", "16843009", "Beta 24", "amd");
        Assert.NotEqual(a.PhysicalId, b.PhysicalId);
        var registry = new SequenceRegistry([a, b]);

        // ADLX lists both: refused.
        using (var both = new FakeAdlx(registry.List, ("Alpha 27", "Serial: 16843009"), ("Beta 24", "Serial: 16843009")))
        {
            Assert.Equal("AMD_DISPLAY_AMBIGUOUS", Assert.Throws<DisplayOperationException>(() =>
                both.Provider.Restore(a, registry.Current, CapturedAmd.Original)).Code);
            Assert.Empty(both.CustomColorRequests);
        }

        // ADLX briefly lists only B. Windows lists A and B throughout.
        using var adlx = new FakeAdlx(registry.List, ("Beta 24", "Serial: 16843009"));
        var baselines = Manager(registry, adlx);
        baselines.Capture(a.Id);
        var readsBefore = registry.Reads;

        var error = Assert.Throws<DisplayOperationException>(() => baselines.Restore(a.Id));

        Assert.Equal("BASELINE_RESTORE_FAILED", error.Code);
        Assert.Contains("Another AMD display in Windows reports the same serial", error.Message);
        Assert.Empty(adlx.CustomColorRequests);
        Assert.Equal(70, adlx.Brightness[0]);
        Assert.True(baselines.HasBaseline(a.Id));
        Assert.Equal(1, registry.Reads - readsBefore);
        Assert.Equal(AmdDisplaySelector.SerialPass, adlx.Logged.Last()["pass"]!.GetValue<string>());
    }

    [Fact]
    public void TwoPanelsSharingAPhysicalIdCannotPassAsOneAmdDisplay()
    {
        // #124 re-review 2, P2-2. Same manufacturer and serial, different product:
        // one physical ID, two AMD endpoints.
        var a = Endpoint("display:a", "XYZ", "16843009", "XG2402 Pro", "amd");
        var b = Endpoint("display:b", "XYZ", "16843009", "XG2402", "amd");
        Assert.Equal(a.PhysicalId, b.PhysicalId);
        var registry = new SequenceRegistry([a, b]);
        // ADLX lists only B; its EDID text does not carry the serial as a token,
        // and its name is contained in A's.
        using var adlx = new FakeAdlx(registry.List, ("XG2402", "00FFFFFFFFFFFF00"));
        var baselines = Manager(registry, adlx);
        baselines.Capture(a.Id);

        var error = Assert.Throws<DisplayOperationException>(() => baselines.Restore(a.Id));

        Assert.Equal("BASELINE_RESTORE_FAILED", error.Code);
        Assert.Empty(adlx.CustomColorRequests);
        Assert.Equal(70, adlx.Brightness[0]);
        Assert.True(baselines.HasBaseline(a.Id));
    }

    [Fact]
    public void TwoPanelsSharingAPhysicalIdAreRefusedWhenAdlxListsBoth()
    {
        var a = Endpoint("display:a", "XYZ", "16843009", "XG2402 Pro", "amd");
        var b = Endpoint("display:b", "XYZ", "16843009", "XG2402", "amd");
        IReadOnlyList<DisplayDescriptor> windows = [a, b];
        using var adlx = new FakeAdlx(() => windows, ("XG2402 Pro", "00FF"), ("XG2402", "00FF"));

        Assert.Equal("AMD_DISPLAY_AMBIGUOUS", Assert.Throws<DisplayOperationException>(() =>
            adlx.Provider.Restore(a, windows, CapturedAmd.Original)).Code);
        Assert.Empty(adlx.CustomColorRequests);
    }

    [Fact]
    public void ASecondAmdMonitorAddedAfterANameCaptureBlocksRestoreUntilItIsRemoved()
    {
        // #124 re-review 2, P2-3: the documented recovery is to disconnect the
        // other display, then Retry or use the emergency shortcut.
        var vg278 = Endpoint("display:vg278", "AUS", "JCLMQS152284", "VG278", "amd");
        var other = Endpoint("display:other", "DEL", "ZZZ99999", "Dell P2422H", "amd");
        var registry = new SequenceRegistry([vg278]);
        using var adlx = new FakeAdlx(registry.List, ("VG278", ""));
        var baselines = Manager(registry, adlx);
        baselines.Capture(vg278.Id);

        registry.Current = [vg278, other];
        Assert.Equal("BASELINE_RESTORE_FAILED", Assert.Throws<DisplayOperationException>(() => baselines.Restore(vg278.Id)).Code);
        Assert.Equal("BASELINE_RESTORE_FAILED", Assert.Throws<DisplayOperationException>(() =>
            baselines.RestoreAll(failOnError: true, discardDisconnected: true)).Code);
        Assert.Empty(adlx.CustomColorRequests);
        Assert.True(baselines.HasBaseline(vg278.Id));

        registry.Current = [vg278];
        Assert.True(baselines.Restore(vg278.Id)["restored"]!.GetValue<bool>());
        Assert.Equal([0], adlx.CustomColorRequests);
        Assert.Equal(20, adlx.Brightness[0]);
    }

    [Fact]
    public void AThrowingLogWriterChangesNoSelectionRestoreOrError()
    {
        var registry = new SequenceRegistry([First, Second]);
        using var adlx = new FakeAdlx(registry.List, (First.Name, "Serial: FIRST123"), (Second.Name, "Serial: OTHER456"))
        {
            ThrowOnLog = true
        };
        var baselines = Manager(registry, adlx);
        baselines.Capture(First.Id);

        Assert.True(baselines.Restore(First.Id)["restored"]!.GetValue<bool>());
        Assert.Equal([0], adlx.CustomColorRequests);
        Assert.Equal(20, adlx.Brightness[0]);

        // The selection failure, not the log failure, is what the caller sees.
        var unidentified = First with { SerialNumber = null };
        Assert.Equal("AMD_DISPLAY_AMBIGUOUS", Assert.Throws<DisplayOperationException>(() =>
            adlx.Provider.Restore(unidentified, registry.Current, CapturedAmd.Original)).Code);
        Assert.Equal([0], adlx.CustomColorRequests);
        Assert.True(adlx.LogAttempts >= 2);
    }

    [Fact]
    public void SuccessIsLoggedAfterTheColorActionAndRepeatsAreDroppedWhateverTheAdlxOrder()
    {
        IReadOnlyList<DisplayDescriptor> windows = [First, Second];
        using var adlx = new FakeAdlx(() => windows, (First.Name, "Serial: FIRST123"), (Second.Name, "Serial: OTHER456"));
        int? brightnessWhenLogged = null;
        adlx.OnLog = _ => brightnessWhenLogged = adlx.Brightness[0];

        adlx.Provider.Restore(First, windows, CapturedAmd.Original);
        adlx.ReverseOrder = true;
        adlx.Provider.Restore(First, windows, CapturedAmd.Original);
        adlx.ReverseOrder = false;
        adlx.Provider.Restore(First, windows, CapturedAmd.Original);

        Assert.Equal(20, brightnessWhenLogged);
        var entry = Assert.Single(adlx.Logged);
        Assert.Equal("AmdDisplaySelected", entry["eventName"]!.GetValue<string>());
        Assert.Equal(AmdDisplaySelector.SerialPass, entry["pass"]!.GetValue<string>());
        Assert.Equal("notRead", entry["currentWindowsList"]!.GetValue<string>());
        // The serial pass reaches the same ADLX display in either order.
        Assert.Equal([0, 0, 0], adlx.CustomColorRequests);
    }

    [Theory]
    [InlineData(null, "AMD_DISPLAY_AMBIGUOUS")]
    [InlineData(1, "AMD_ADLX_FAILED")]
    public void RefusesColorAndReleasesAcquiredPointersOnSelectionAndListFailure(int? failAt, string expectedCode)
    {
        var candidate = First with { SerialNumber = null };
        IReadOnlyList<DisplayDescriptor> windows = [candidate];
        using var adlx = new FakeAdlx(() => windows, (First.Name, ""), (First.Name, "")) { FailAt = failAt };

        var state = adlx.Provider.GetState(candidate, windows);
        Assert.False(state.Brightness.Supported);
        Assert.Contains(failAt is null ? "ADLX lists more than one display" : "IADLXDisplayList.At", state.Brightness.Reason);
        Assert.Equal(expectedCode, Assert.Throws<DisplayOperationException>(() =>
            adlx.Provider.Restore(candidate, windows, CapturedAmd.Original)).Code);
        Assert.Equal(expectedCode, Assert.Throws<DisplayOperationException>(() =>
            adlx.Provider.SetBrightness(candidate, windows, 60)).Code);

        Assert.Empty(adlx.CustomColorRequests);
        Assert.Equal(3, adlx.Releases(adlx.Displays[0]));
        Assert.Equal(failAt is null ? 3 : 0, adlx.Releases(adlx.Displays[1]));
        Assert.Equal(3, adlx.Releases(adlx.DisplayList));
    }

    private static BaselineManager Manager(SequenceRegistry registry, FakeAdlx adlx) =>
        new(registry, new UnusedGamma(), new UnusedNvidia(), new CapturedAmd(adlx.Provider));

    private static DisplayDescriptor Endpoint(string id, string manufacturer, string serial, string name, string vendor) =>
        HdrDisplaySafetyTests.Display(hdr: false, vendor) with
        {
            Id = id,
            PhysicalId = PhysicalDisplayIdentity.Create(id, manufacturer, serial),
            Name = name,
            Manufacturer = manufacturer,
            SerialNumber = serial
        };

    /// <summary>Returns queued snapshots first, then <see cref="Current"/>; throws when <see cref="Fail"/> is set.</summary>
    private sealed class SequenceRegistry(IReadOnlyList<DisplayDescriptor> current) : IDisplayRegistry
    {
        internal IReadOnlyList<DisplayDescriptor> Current = current;
        internal readonly Queue<IReadOnlyList<DisplayDescriptor>> Upcoming = new();
        internal bool Fail;
        internal int Reads;

        public IReadOnlyList<DisplayDescriptor> List()
        {
            Reads++;
            if (Upcoming.Count > 0) return Upcoming.Dequeue();
            if (Fail) throw new InvalidOperationException("Display topology changed repeatedly during enumeration.");
            return Current;
        }
    }

    private sealed class UnusedGamma : IWindowsGammaProvider
    {
        public bool IsSupported(string name) => false;
        public GammaRamp Read(string name) => throw new InvalidOperationException();
        public void Write(string name, GammaRamp ramp) => throw new InvalidOperationException();
    }

    private sealed class UnusedNvidia : INvidiaColorProvider
    {
        public NvidiaDisplayState GetState(DisplayDescriptor display) => new(CapturedAmd.Unavailable, CapturedAmd.Unavailable);
        public int SetSaturation(DisplayDescriptor display, double value) => throw new InvalidOperationException();
        public int SetHue(DisplayDescriptor display, double value) => throw new InvalidOperationException();
        public void Restore(DisplayDescriptor display, NvidiaDisplayState baseline) => throw new InvalidOperationException();
    }

    /// <summary>Stands in for a successful earlier capture; restores go through the real provider.</summary>
    private sealed class CapturedAmd(AmdAdlxProvider provider) : IAmdColorProvider
    {
        internal static readonly ProviderControlState Unavailable = new(false, null, null, null, null, "Not used");
        internal static readonly AmdDisplayState Original =
            new(new(true, 20, -100, 100, null, null), Unavailable, Unavailable, Unavailable, Unavailable);
        public AmdDisplayState GetState(DisplayDescriptor display, IReadOnlyList<DisplayDescriptor> topology) => Original;
        public void Restore(DisplayDescriptor display, IReadOnlyList<DisplayDescriptor> topology, AmdDisplayState baseline) =>
            provider.Restore(display, topology, baseline);
        public int SetBrightness(DisplayDescriptor display, IReadOnlyList<DisplayDescriptor> topology, double value) => throw new InvalidOperationException();
        public int SetContrast(DisplayDescriptor display, IReadOnlyList<DisplayDescriptor> topology, double value) => throw new InvalidOperationException();
        public int SetSaturation(DisplayDescriptor display, IReadOnlyList<DisplayDescriptor> topology, double value) => throw new InvalidOperationException();
        public int SetHue(DisplayDescriptor display, IReadOnlyList<DisplayDescriptor> topology, double value) => throw new InvalidOperationException();
        public int SetColorTemperature(DisplayDescriptor display, IReadOnlyList<DisplayDescriptor> topology, double value) => throw new InvalidOperationException();
    }

    /// <summary>
    /// Every vtable slot the lookup and a brightness restore use is a managed
    /// callback. A null name or EDID makes that string query fail. Each display
    /// starts at brightness 70.
    /// </summary>
    private sealed class FakeAdlx : IDisposable
    {
        private readonly List<IntPtr> allocations = [];
        private readonly List<Delegate> callbacks = [];
        private readonly Dictionary<IntPtr, int> releaseCounts = [];
        private readonly IntPtr services;
        private readonly (IntPtr Name, IntPtr Edid)[] strings;
        private readonly IntPtr[] customColors;

        internal FakeAdlx(Func<IReadOnlyList<DisplayDescriptor>> windows, params (string? Name, string? Edid)[] displays)
        {
            services = Interface(17);
            DisplayList = Interface(12);
            Displays = displays.Select(_ => Interface(8)).ToArray();
            customColors = displays.Select(_ => Interface(15)).ToArray();
            strings = displays.Select(display => (StringPointer(display.Name), StringPointer(display.Edid))).ToArray();
            Brightness = displays.Select(_ => 70).ToArray();
            Bind(services, 4, "GetInterface", nameof(GetDisplays));
            Bind(services, 16, "GetDisplayInterface", nameof(GetCustomColor));
            Bind(DisplayList, 3, "GetSize", nameof(Size));
            Bind(DisplayList, 11, "ListAt", nameof(At));
            foreach (var display in Displays)
            {
                Bind(display, 6, "GetStringValue", nameof(Name));
                Bind(display, 7, "GetStringValue", nameof(Edid));
            }
            foreach (var customColor in customColors)
            {
                Bind(customColor, 13, "GetInteger", nameof(GetBrightness));
                Bind(customColor, 14, "SetInteger", nameof(SetBrightness));
            }
            Provider = new AmdAdlxProvider(services, windows, Log);
        }

        internal AmdAdlxProvider Provider { get; }
        internal IntPtr DisplayList { get; }
        internal IntPtr[] Displays { get; }
        internal int[] Brightness { get; }
        internal List<int> CustomColorRequests { get; } = [];
        internal List<JsonObject> Logged { get; } = [];
        internal int LogAttempts { get; private set; }
        internal Action<JsonObject>? OnLog { get; set; }
        internal bool ThrowOnLog { get; init; }
        /// <summary>IADLXDisplayList.At returns the displays in reverse order.</summary>
        internal bool ReverseOrder { get; set; }
        /// <summary>The list position whose IADLXDisplayList.At fails.</summary>
        internal int? FailAt { get; init; }
        internal int Releases(IntPtr instance) => releaseCounts.GetValueOrDefault(instance);

        private void Log(JsonObject entry)
        {
            LogAttempts++;
            OnLog?.Invoke(entry);
            if (ThrowOnLog) throw new IOException("The diagnostics pipe is broken.");
            Logged.Add(entry);
        }

        private IntPtr Allocate(int bytes)
        {
            var result = Marshal.AllocCoTaskMem(bytes);
            allocations.Add(result);
            return result;
        }

        private IntPtr StringPointer(string? value)
        {
            if (value is null) return IntPtr.Zero;
            var result = Marshal.StringToCoTaskMemUTF8(value);
            allocations.Add(result);
            return result;
        }

        private IntPtr Interface(int slots)
        {
            var vtable = Allocate(slots * IntPtr.Size);
            for (var slot = 0; slot < slots; slot++) Marshal.WriteIntPtr(vtable, slot * IntPtr.Size, IntPtr.Zero);
            var result = Allocate(IntPtr.Size);
            Marshal.WriteIntPtr(result, vtable);
            Bind(result, 1, "ReleaseInterface", nameof(Release));
            return result;
        }

        private void Bind(IntPtr instance, int slot, string delegateTypeName, string method)
        {
            var delegateType = typeof(AmdAdlxProvider).GetNestedType(delegateTypeName, BindingFlags.NonPublic)!;
            var callback = GetType().GetMethod(method, BindingFlags.Instance | BindingFlags.NonPublic)!.CreateDelegate(delegateType, this);
            callbacks.Add(callback);
            Marshal.WriteIntPtr(Marshal.ReadIntPtr(instance), slot * IntPtr.Size, Marshal.GetFunctionPointerForDelegate(callback));
        }

        private long Release(IntPtr self) => releaseCounts[self] = Releases(self) + 1;
        private int GetDisplays(IntPtr _, out IntPtr value) { value = DisplayList; return 0; }
        private uint Size(IntPtr _) => (uint)Displays.Length;

        private int At(IntPtr _, uint position, out IntPtr value)
        {
            if (FailAt == (int)position)
            {
                value = IntPtr.Zero;
                return 3;
            }
            value = Displays[ReverseOrder ? Displays.Length - 1 - (int)position : (int)position];
            return 0;
        }

        private int Name(IntPtr display, out IntPtr value) => StringResult(strings[Array.IndexOf(Displays, display)].Name, out value);
        private int Edid(IntPtr display, out IntPtr value) => StringResult(strings[Array.IndexOf(Displays, display)].Edid, out value);
        private static int StringResult(IntPtr pointer, out IntPtr value)
        {
            value = pointer;
            return pointer == IntPtr.Zero ? 3 : 0;
        }

        private int GetCustomColor(IntPtr _, IntPtr display, out IntPtr value)
        {
            var index = Array.IndexOf(Displays, display);
            CustomColorRequests.Add(index);
            value = customColors[index];
            return 0;
        }

        private int GetBrightness(IntPtr customColor, out int value)
        {
            value = Brightness[Array.IndexOf(customColors, customColor)];
            return 0;
        }

        private int SetBrightness(IntPtr customColor, int value)
        {
            Brightness[Array.IndexOf(customColors, customColor)] = value;
            return 0;
        }

        public void Dispose()
        {
            Provider.Dispose();
            foreach (var pointer in allocations) Marshal.FreeCoTaskMem(pointer);
            GC.KeepAlive(callbacks);
        }
    }
}
