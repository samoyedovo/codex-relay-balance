using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class LaunchWithFees
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (Array.IndexOf(args, "--diagnose") >= 0) return Launch(true);

        using (var mutex = new Mutex(false, @"Local\CodexRelayBalance.InlineLauncher"))
        {
            if (!Enter(mutex, 0) && (ActivateCodex() || !Enter(mutex, 2100))) return 0;
            try { return Launch(false); }
            finally { mutex.ReleaseMutex(); }
        }
    }

    private static bool Enter(Mutex mutex, int milliseconds)
    {
        try { return mutex.WaitOne(milliseconds); }
        catch (AbandonedMutexException) { return true; }
    }

    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);

    private static bool ActivateCodex()
    {
        foreach (var process in Process.GetProcessesByName("ChatGPT"))
        {
            using (process)
            {
                try
                {
                    IntPtr window = process.MainWindowHandle;
                    if (window == IntPtr.Zero || process.MainModule.FileVersionInfo.ProductName != "Codex") continue;
                    if (IsIconic(window)) ShowWindowAsync(window, 9);
                    SetForegroundWindow(window);
                    return true;
                }
                catch (System.ComponentModel.Win32Exception) { }
                catch (InvalidOperationException) { }
            }
        }
        return false;
    }

    private static int Launch(bool diagnose)
    {
        string directory = AppDomain.CurrentDomain.BaseDirectory;
        string script = Path.Combine(directory, "launch-inline.mjs");
        string widget = Path.Combine(directory, "CodexRelayBalance.exe");
        string log = Path.Combine(directory, "inline-launch.log");

        try
        {
            if (!File.Exists(script) || !File.Exists(widget))
                throw new InvalidOperationException("启动文件不完整。请在插件目录重新运行 build.cmd。");
            if (diagnose && Process.GetProcessesByName("ChatGPT").Length == 0)
                throw new InvalidOperationException("启动诊断需要一个已打开的 Codex 窗口。");

            var messages = new StringBuilder();
            using (var child = new Process())
            {
                child.StartInfo = new ProcessStartInfo
                {
                    FileName = "node.exe",
                    Arguments = "\"" + script + "\"",
                    WorkingDirectory = Environment.SystemDirectory,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8
                };
                child.ErrorDataReceived += (sender, data) =>
                {
                    if (!String.IsNullOrEmpty(data.Data)) messages.AppendLine(data.Data);
                };
                child.Start();
                child.BeginErrorReadLine();

                bool ready = false;
                string line;
                while ((line = child.StandardOutput.ReadLine()) != null)
                {
                    WriteLog(log, line);
                    if (diagnose || ready || line != "本轮费用已接入原版 Codex。") continue;
                    ready = true;
                    using (var worker = Process.Start(new ProcessStartInfo
                    {
                        FileName = widget,
                        WorkingDirectory = directory,
                        UseShellExecute = false,
                        CreateNoWindow = true
                    })) { }
                }

                child.WaitForExit();
                if (child.ExitCode == 0) return 0;
                string failure = messages.ToString().Trim();
                throw new InvalidOperationException(String.IsNullOrEmpty(failure) ? "费用标签没有连上，请重新打开 Codex。" : failure);
            }
        }
        catch (Exception error)
        {
            string failure = error is System.ComponentModel.Win32Exception
                ? "启动组件失败。请确认已安装 Node.js 24，并且可以从 PATH 运行 node.exe。"
                : error.Message;
            WriteLog(log, failure);
            if (!diagnose) MessageBox.Show(failure, "Codex · 显示费用", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 1;
        }
    }

    private static void WriteLog(string path, string message)
    {
        try { File.WriteAllText(path, message + Environment.NewLine, Encoding.UTF8); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
