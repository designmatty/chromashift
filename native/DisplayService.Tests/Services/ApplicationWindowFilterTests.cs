using ChromaShift.DisplayService.Core;
using ChromaShift.DisplayService.Services;
using Xunit;

namespace ChromaShift.DisplayService.Tests.Services;

public sealed class ApplicationWindowFilterTests
{
    private const uint GameProcess = 42;
    private static readonly IntPtr GameWindow = new(10);

    [Fact]
    public void CountsAVisibleUnownedWindowOfTheProcess()
    {
        var probe = new FakeProbe(new FakeWindow(GameWindow, GameProcess));

        Assert.True(ApplicationWindowFilter.HasApplicationWindow(probe, probe.Handles, GameProcess));
    }

    [Fact]
    public void IgnoresWindowsOwnedByOtherProcesses()
    {
        var probe = new FakeProbe(new FakeWindow(GameWindow, 7));

        Assert.False(ApplicationWindowFilter.HasApplicationWindow(probe, probe.Handles, GameProcess));
    }

    [Fact]
    public void ReportsAbsentForAProcessThatRunsOnlyInTheTray()
    {
        // A close-to-tray app keeps hidden, tool and owned windows alive.
        var probe = new FakeProbe(
            new FakeWindow(new IntPtr(10), GameProcess) { Visible = false },
            new FakeWindow(new IntPtr(11), GameProcess) { ToolWindow = true },
            new FakeWindow(new IntPtr(12), GameProcess) { Owned = true },
            new FakeWindow(new IntPtr(13), GameProcess) { Cloaked = true });

        Assert.False(ApplicationWindowFilter.HasApplicationWindow(probe, probe.Handles, GameProcess));
    }

    [Fact]
    public void ExcludesTheShellWindow()
    {
        var probe = new FakeProbe(new FakeWindow(GameWindow, GameProcess) { Shell = true });

        Assert.False(ApplicationWindowFilter.HasApplicationWindow(probe, probe.Handles, GameProcess));
    }

    [Fact]
    public void FindsAPresentWindowAmongFilteredOnes()
    {
        var probe = new FakeProbe(
            new FakeWindow(new IntPtr(10), GameProcess) { Visible = false },
            new FakeWindow(new IntPtr(11), GameProcess));

        Assert.True(ApplicationWindowFilter.HasApplicationWindow(probe, probe.Handles, GameProcess));
    }

    [Fact]
    public void NeverMatchesProcessZero()
    {
        // GetWindowThreadProcessId reports zero for a window it cannot resolve.
        var probe = new FakeProbe(new FakeWindow(GameWindow, 0));

        Assert.False(ApplicationWindowFilter.HasApplicationWindow(probe, probe.Handles, 0));
    }

    [Fact]
    public void FailsTheRequestWhenEnumerationFails()
    {
        var exception = Assert.Throws<DisplayOperationException>(
            () => ApplicationWindowFilter.EnsureEnumerated(false, 1400));

        Assert.Equal("WINDOW_ENUMERATION_FAILED", exception.Code);
        Assert.Contains("1400", exception.Message);
    }

    [Fact]
    public void AcceptsACompletedEnumeration()
    {
        ApplicationWindowFilter.EnsureEnumerated(true, 0);
    }

    private sealed record FakeWindow(IntPtr Handle, uint ProcessId)
    {
        public bool Shell { get; init; }
        public bool Visible { get; init; } = true;
        public bool Owned { get; init; }
        public bool ToolWindow { get; init; }
        public bool Cloaked { get; init; }
    }

    private sealed class FakeProbe(params FakeWindow[] windows) : ITopLevelWindowProbe
    {
        private readonly Dictionary<IntPtr, FakeWindow> _windows =
            windows.ToDictionary(window => window.Handle);

        public IReadOnlyList<IntPtr> Handles { get; } = windows.Select(window => window.Handle).ToList();

        public bool IsShellWindow(IntPtr window) => _windows[window].Shell;

        public bool IsVisible(IntPtr window) => _windows[window].Visible;

        public bool HasOwner(IntPtr window) => _windows[window].Owned;

        public bool IsToolWindow(IntPtr window) => _windows[window].ToolWindow;

        public bool IsCloaked(IntPtr window) => _windows[window].Cloaked;

        public uint GetProcessId(IntPtr window) => _windows[window].ProcessId;
    }
}
