using ChromaShift.DisplayService.Core;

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

    /// <summary>
    /// A partial window list could report an open app as closed, so a failed
    /// enumeration fails the request and Electron keeps the remembered app.
    /// </summary>
    internal static void EnsureEnumerated(bool enumerated, int win32Error)
    {
        if (!enumerated)
        {
            throw new DisplayOperationException(
                "WINDOW_ENUMERATION_FAILED",
                $"EnumWindows failed with Win32 error {win32Error}.");
        }
    }

    internal static bool HasApplicationWindow(
        ITopLevelWindowProbe probe,
        IEnumerable<IntPtr> windows,
        uint processId) =>
        processId != 0 &&
        windows.Any(window => probe.GetProcessId(window) == processId && IsApplicationWindow(probe, window));
}
