namespace ChromaShift.DisplayService.Services;

/// <summary>Reads the window facts the application-window filter needs.</summary>
internal interface ITopLevelWindowProbe
{
    bool IsShellWindow(IntPtr window);

    bool IsVisible(IntPtr window);

    bool HasOwner(IntPtr window);

    bool IsToolWindow(IntPtr window);

    bool IsCloaked(IntPtr window);

    uint GetProcessId(IntPtr window);
}

/// <summary>
/// Decides which top-level windows represent an application: visible (minimized
/// included), uncloaked, unowned, not a tool window, and not the shell window.
/// </summary>
internal static class ApplicationWindowFilter
{
    internal static bool IsApplicationWindow(ITopLevelWindowProbe probe, IntPtr window) =>
        !probe.IsShellWindow(window) &&
        probe.IsVisible(window) &&
        !probe.HasOwner(window) &&
        !probe.IsToolWindow(window) &&
        !probe.IsCloaked(window);

    internal static bool HasApplicationWindow(
        ITopLevelWindowProbe probe,
        IEnumerable<IntPtr> windows,
        uint processId) =>
        processId != 0 &&
        windows.Any(window => probe.GetProcessId(window) == processId && IsApplicationWindow(probe, window));
}
