using System.Reflection;
using System.Runtime.InteropServices;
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
    public void APartialAdlxSnapshotCannotRestoreAnotherPanelOrReleaseTheBaseline()
    {
        // Windows still lists both same-model displays; ADLX briefly lists only the second.
        using var adlx = new FakeAdlx([First, Second], (First.Name, "Serial: OTHER456"));
        var baselines = new BaselineManager(new Registry([First, Second]), new UnusedGamma(), new UnusedNvidia(), new CapturedAmd(adlx.Provider));
        baselines.Capture(First.Id);
        baselines.Capture(Second.Id);

        var error = Assert.Throws<DisplayOperationException>(() => baselines.Restore(First.Id));
        Assert.Equal("BASELINE_RESTORE_FAILED", error.Code);
        Assert.Contains("ChromaShift cannot confirm which AMD display is Test display", error.Message);
        var result = baselines.RestoreAll()["displays"]!.AsArray()
            .Single(entry => entry!["displayId"]!.GetValue<string>() == First.Id)!;
        Assert.False(result["restored"]!.GetValue<bool>());
        Assert.Equal("BASELINE_RESTORE_FAILED", result["code"]!.GetValue<string>());
        Assert.True(baselines.HasBaseline(First.Id));

        // Restore-all also restored the second display by serial; the first was never touched.
        Assert.Equal([0], adlx.CustomColorRequests);
        Assert.Equal(20, adlx.Brightness[0]);
        Assert.False(baselines.HasBaseline(Second.Id));
        Assert.Equal(adlx.Releases(adlx.DisplayList), adlx.Releases(adlx.Displays[0]));
    }

    [Theory]
    [InlineData(null, "AMD_DISPLAY_AMBIGUOUS")]
    [InlineData(1, "AMD_ADLX_FAILED")]
    public void RefusesColorAndReleasesAcquiredPointersOnSelectionAndListFailure(int? failAt, string expectedCode)
    {
        var candidate = First with { SerialNumber = null };
        using var adlx = new FakeAdlx([candidate], (First.Name, ""), (First.Name, "")) { FailAt = failAt };

        var state = adlx.Provider.GetState(candidate);
        Assert.False(state.Brightness.Supported);
        Assert.Contains(failAt is null ? "More than one ADLX display may match its name" : "IADLXDisplayList.At", state.Brightness.Reason);
        Assert.Equal(expectedCode, Assert.Throws<DisplayOperationException>(() =>
            adlx.Provider.Restore(candidate, CapturedAmd.Original)).Code);
        Assert.Equal(expectedCode, Assert.Throws<DisplayOperationException>(() => adlx.Provider.SetBrightness(candidate, 60)).Code);

        Assert.Empty(adlx.CustomColorRequests);
        Assert.Equal(3, adlx.Releases(adlx.Displays[0]));
        Assert.Equal(failAt is null ? 3 : 0, adlx.Releases(adlx.Displays[1]));
        Assert.Equal(3, adlx.Releases(adlx.DisplayList));
    }

    [Fact]
    public void AnotherEndpointOfTheSamePhysicalDisplayDoesNotBlockTheNameMatch()
    {
        // The G60SD on two connectors: two endpoint IDs, one stable physical ID.
        var displayPort = First with { Id = "display:dp", PhysicalId = "display:panel", Name = "Odyssey G60SD", SerialNumber = "HNAY301023" };
        var hdmi = displayPort with { Id = "display:hdmi" };
        using (var adlx = new FakeAdlx([displayPort, hdmi], ("Odyssey G60SD", "")))
        {
            adlx.Provider.Restore(displayPort, CapturedAmd.Original);
            Assert.Equal([0], adlx.CustomColorRequests);
            Assert.Equal(20, adlx.Brightness[0]);
        }

        // Without a usable serial each endpoint is its own physical display, so the other blocks.
        var unidentifiedDisplayPort = displayPort with { PhysicalId = displayPort.Id, SerialNumber = null };
        var unidentifiedHdmi = hdmi with { PhysicalId = hdmi.Id, SerialNumber = null };
        using (var adlx = new FakeAdlx([unidentifiedDisplayPort, unidentifiedHdmi], ("Odyssey G60SD", "")))
        {
            Assert.Equal("AMD_DISPLAY_AMBIGUOUS", Assert.Throws<DisplayOperationException>(() =>
                adlx.Provider.Restore(unidentifiedDisplayPort, CapturedAmd.Original)).Code);
            Assert.Empty(adlx.CustomColorRequests);
        }
    }

    [Fact]
    public void OtherVendorsDoNotBlockAndAnUnreadableWindowsListFailsTheNameMatchClosed()
    {
        var nvidia = Second with { Adapter = Second.Adapter with { Vendor = "nvidia" } };
        using (var adlx = new FakeAdlx([First, nvidia], (First.Name, "")))
        {
            adlx.Provider.Restore(First, CapturedAmd.Original);
            Assert.Equal([0], adlx.CustomColorRequests);
        }

        using (var adlx = new FakeAdlx(null, (First.Name, ""), ("Other model", "Serial: FIRST123")))
        {
            // The serial pass needs no Windows list; the name pass refuses without one.
            adlx.Provider.Restore(First, CapturedAmd.Original);
            Assert.Equal([1], adlx.CustomColorRequests);
            Assert.Equal("AMD_DISPLAY_AMBIGUOUS", Assert.Throws<DisplayOperationException>(() =>
                adlx.Provider.Restore(First with { SerialNumber = null }, CapturedAmd.Original)).Code);
            Assert.Equal([1], adlx.CustomColorRequests);
        }
    }

    private sealed class Registry(IReadOnlyList<DisplayDescriptor> displays) : IDisplayRegistry
    {
        public IReadOnlyList<DisplayDescriptor> List() => displays;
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
        public AmdDisplayState GetState(DisplayDescriptor display) => Original;
        public void Restore(DisplayDescriptor display, AmdDisplayState baseline) => provider.Restore(display, baseline);
        public int SetBrightness(DisplayDescriptor display, double value) => throw new InvalidOperationException();
        public int SetContrast(DisplayDescriptor display, double value) => throw new InvalidOperationException();
        public int SetSaturation(DisplayDescriptor display, double value) => throw new InvalidOperationException();
        public int SetHue(DisplayDescriptor display, double value) => throw new InvalidOperationException();
        public int SetColorTemperature(DisplayDescriptor display, double value) => throw new InvalidOperationException();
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

        /// <param name="windows">The Windows list the provider reads; null makes that read throw.</param>
        internal FakeAdlx(IReadOnlyList<DisplayDescriptor>? windows, params (string? Name, string? Edid)[] displays)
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
            Provider = new AmdAdlxProvider(
                services,
                () => windows ?? throw new InvalidOperationException("Windows display enumeration failed."));
        }

        internal AmdAdlxProvider Provider { get; }
        internal IntPtr DisplayList { get; }
        internal IntPtr[] Displays { get; }
        internal int[] Brightness { get; }
        internal List<int> CustomColorRequests { get; } = [];
        /// <summary>The display index whose IADLXDisplayList.At fails.</summary>
        internal int? FailAt { get; init; }
        internal int Releases(IntPtr instance) => releaseCounts.GetValueOrDefault(instance);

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

        private int At(IntPtr _, uint index, out IntPtr value)
        {
            if (FailAt == (int)index)
            {
                value = IntPtr.Zero;
                return 3;
            }
            value = Displays[index];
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
