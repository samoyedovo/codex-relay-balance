using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        using (var instance = new Mutex(false, @"Local\CodexRelayBalance"))
        {
            try { if (!instance.WaitOne(0)) return; }
            catch (AbandonedMutexException) { }
            try
            {
                NativeWindowInfo.EnableDpiAwareness();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var widget = new WidgetSession()) Application.Run(widget);
            }
            finally { instance.ReleaseMutex(); }
        }
    }
}

public sealed class Reading
{
    public string Kind { get; set; }
    public string Fee { get; set; }
    public string State { get; set; }
    public string ProviderId { get; set; }
    public string Provider { get; set; }
    public string Amount { get; set; }
}

internal sealed class WidgetSession : ApplicationContext
{
    private readonly BalanceCard card = new BalanceCard();
    private readonly Timer positionTimer = new Timer { Interval = 200 };
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    private readonly NotifyIcon tray;
    private readonly JavaScriptSerializer serializer = new JavaScriptSerializer();
    private IntPtr lastWindow;
    private IntPtr openCodexWindow;
    private bool isCodex;
    private bool disposed;
    private Process worker;
    private DateTime nextWorkerStart;
    private DateTime workerUpdated;
    private Reading lastReading;
    private Reading lastSuccess;
    private DateTime lastSuccessAt;
    private string fee;

    public WidgetSession()
    {
        menu.Items.Add("立即刷新", null, (sender, args) => RefreshNow());
        menu.Items.Add("退出余额浮窗", null, (sender, args) => ExitThread());
        tray = new NotifyIcon { Icon = SystemIcons.Information, Text = "Codex 中转站余额 · 等待 Codex", ContextMenuStrip = menu, Visible = true };
        tray.DoubleClick += (sender, args) => RefreshNow();
        card.Click += (sender, args) => RefreshNow();
        positionTimer.Tick += (sender, args) => MoveCard();
        positionTimer.Start();
    }

    private void MoveCard()
    {
        IntPtr window = NativeWindowInfo.ForegroundWindow();
        if (window != lastWindow)
        {
            lastWindow = window;
            isCodex = NativeWindowInfo.IsCodex(window);
        }

        UpdateOpenWindow(isCodex ? window : IntPtr.Zero);
        if (openCodexWindow != IntPtr.Zero)
        {
            DateTime now = DateTime.UtcNow;
            if (worker != null && now - workerUpdated > TimeSpan.FromSeconds(35)) StopWorker();
            if (worker == null && now >= nextWorkerStart) StartWorker();
        }

        Rectangle bounds;
        if (!isCodex || !NativeWindowInfo.TryGetBounds(window, out bounds))
        {
            if (card.Visible) card.Hide();
            return;
        }

        float scale = NativeWindowInfo.GetScale(window);
        int width = (int)Math.Round(BalanceCard.CardWidth * scale);
        int height = (int)Math.Round(BalanceCard.CardHeight * scale);
        int margin = (int)Math.Round(16 * scale);
        Rectangle screen = Screen.FromRectangle(bounds).WorkingArea;
        int x = Math.Min(bounds.Right, screen.Right) - width - margin;
        int y = Math.Max(bounds.Top + (int)Math.Round(52 * scale), screen.Top + margin);
        if (x < Math.Max(bounds.Left, screen.Left) + margin || y + height > Math.Min(bounds.Bottom, screen.Bottom))
        {
            if (card.Visible) card.Hide();
            return;
        }

        var target = new Rectangle(x, y, width, height);
        if (card.Bounds != target) card.Bounds = target;
        if (!card.Visible) card.Show();
    }

    private void UpdateOpenWindow(IntPtr foregroundCodex)
    {
        if (foregroundCodex != IntPtr.Zero && NativeWindowInfo.IsWindowVisible(foregroundCodex))
        {
            openCodexWindow = foregroundCodex;
        }
        else if (openCodexWindow != IntPtr.Zero && !NativeWindowInfo.IsWindowVisible(openCodexWindow))
        {
            openCodexWindow = IntPtr.Zero;
            StopWorker();
            lastReading = null;
            lastSuccess = null;
            fee = null;
            tray.Text = "Codex 中转站余额 · 等待 Codex";
            card.Display(null, null, "正在查询", null, false);
        }
    }

    private void RefreshNow()
    {
        if (disposed || openCodexWindow == IntPtr.Zero) return;
        if (worker == null)
        {
            StartWorker();
            return;
        }
        try { worker.StandardInput.WriteLine("refresh"); }
        catch (IOException) { StopWorker(); }
        catch (InvalidOperationException) { StopWorker(); }
    }

    private void DisplayReading()
    {
        var reading = lastReading;
        if (reading == null)
        {
            card.Display(null, null, "正在查询", FeeText(fee), false);
            return;
        }
        bool temporary = reading.State == "networkError" || reading.State == "httpError" || reading.State == "rateLimit" || reading.State == "invalidResponse";
        bool showLast = temporary && lastSuccess != null && lastSuccess.ProviderId == reading.ProviderId;
        if (!showLast && reading.State != "ok") lastSuccess = null;

        string amount = showLast ? lastSuccess.Amount : reading.Amount;
        string status = StatusText(reading.State);
        if (reading.State == "ok" || showLast) status += " · " + lastSuccessAt.ToString("HH:mm:ss");
        card.Display(reading.Provider, amount, status, FeeText(fee), reading.State == "ok");
        string tooltip = String.IsNullOrEmpty(amount) ? "Codex 中转站余额 · " + status : "Codex 中转站余额 · " + amount + " · " + status;
        tray.Text = tooltip.Substring(0, Math.Min(63, tooltip.Length));
    }

    private async void StartWorker()
    {
        string script = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "turn-watch.mjs");
        var start = new ProcessStartInfo
        {
            FileName = "node.exe",
            Arguments = "\"" + script + "\" --watch",
            WorkingDirectory = Environment.SystemDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8
        };
        Process current = null;
        try
        {
            worker = current = Process.Start(start);
            workerUpdated = DateTime.UtcNow;
            current.BeginErrorReadLine();
            string json;
            while ((json = await current.StandardOutput.ReadLineAsync()) != null)
            {
                if (disposed || current != worker) break;
                Reading reading = serializer.Deserialize<Reading>(json);
                if (reading == null) continue;
                workerUpdated = DateTime.UtcNow;
                fee = reading.Fee;
                if (reading.Kind == "Balance")
                {
                    lastReading = reading;
                    if (reading.State == "ok")
                    {
                        lastSuccess = reading;
                        lastSuccessAt = DateTime.Now;
                    }
                }
                DisplayReading();
            }
        }
        catch (Exception)
        {
            // A failed worker is restarted by the window timer while Codex is open.
        }
        finally
        {
            if (worker == current)
            {
                StopWorker();
                if (!disposed && openCodexWindow != IntPtr.Zero)
                {
                    lastReading = new Reading { State = "workerError" };
                    DisplayReading();
                }
            }
            if (current != null) current.Dispose();
        }
    }

    private void StopWorker()
    {
        Process current = worker;
        worker = null;
        nextWorkerStart = DateTime.UtcNow.AddSeconds(2);
        if (current == null) return;
        try { if (!current.HasExited) current.Kill(); }
        catch (System.ComponentModel.Win32Exception) { }
        catch (InvalidOperationException) { }
    }

    private static string FeeText(string value)
    {
        switch (value)
        {
            case null:
            case "": return null;
            case "pending": return "本轮费用核对中…";
            case "unavailable": return "本轮费用待确认";
            case "overlap": return "多轮重叠 · 单轮费用未确认";
            default: return "本轮约花费 " + value;
        }
    }

    private static string StatusText(string state)
    {
        switch (state)
        {
            case "ok": return "已更新";
            case "unsupported": return "此线路未适配";
            case "noProvider": return "未找到当前线路";
            case "disabled": return "查询未启用";
            case "missingKey": return "未找到密钥";
            case "authError": return "中转站鉴权失败";
            case "inactive": return "中转站账户不可用";
            case "configError": return "读取 CC Switch 失败";
            case "rateLimit": return "中转站限流";
            case "httpError": return "中转站暂不可用";
            case "networkError": return "连接中断";
            case "invalidResponse": return "未返回有效余额";
            default: return "无法运行余额查询";
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !disposed)
        {
            disposed = true;
            StopWorker();
            positionTimer.Dispose();
            tray.Visible = false;
            tray.Dispose();
            menu.Dispose();
            card.Dispose();
        }
        base.Dispose(disposing);
    }
}

internal sealed class BalanceCard : Form
{
    public const int CardWidth = 218;
    public const int CardHeight = 100;
    private static readonly Color Surface = Color.FromArgb(28, 31, 36);
    private static readonly Color Muted = Color.FromArgb(172, 181, 192);
    private static readonly Color Fresh = Color.FromArgb(105, 229, 176);
    private static readonly Color Warning = Color.FromArgb(244, 188, 113);
    private string heading = "中转站余额";
    private string amount = "—";
    private string status = "正在查询";
    private string fee;
    private bool fresh;

    public BalanceCard()
    {
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        TopMost = true;
        BackColor = Surface;
        Cursor = Cursors.Hand;
        AccessibleName = "Codex 中转站余额，点击刷新";
        DoubleBuffered = true;
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            parameters.ExStyle |= 0x08000000 | 0x00000080; // WS_EX_NOACTIVATE and WS_EX_TOOLWINDOW
            return parameters;
        }
    }

    protected override void OnHandleCreated(EventArgs args)
    {
        base.OnHandleCreated(args);
        NativeWindowInfo.RoundCorners(Handle);
    }

    public void Display(string provider, string value, string detail, string turnFee, bool isFresh)
    {
        heading = "中转站余额" + (String.IsNullOrWhiteSpace(provider) ? "" : " · " + provider);
        amount = String.IsNullOrWhiteSpace(value) ? "—" : value;
        status = detail;
        fee = turnFee;
        fresh = isFresh;
        AccessibleDescription = heading + "，" + amount + "，" + status + (fee == null ? "" : "，" + fee);
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs args)
    {
        base.OnPaint(args);
        var graphics = args.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        float scale = ClientSize.Height / (float)CardHeight;
        using (var border = new Pen(Color.FromArgb(60, 68, 79), Math.Max(1, scale)))
            graphics.DrawRectangle(border, 0, 0, ClientSize.Width - 1, ClientSize.Height - 1);
        Draw(graphics, heading, Muted, "Microsoft YaHei UI", FontStyle.Regular, scale, 12, 7, 18);
        Draw(graphics, amount, fresh ? Fresh : (amount == "—" ? Muted : Warning), "Segoe UI", FontStyle.Bold, scale, 22, 23, 31);
        Draw(graphics, fee, Color.FromArgb(197, 220, 249), "Microsoft YaHei UI", FontStyle.Regular, scale, 12, 54, 19);
        Draw(graphics, status, fresh || amount == "—" ? Muted : Warning, "Microsoft YaHei UI", FontStyle.Regular, scale, 11, 75, 17);
    }

    private void Draw(Graphics graphics, string value, Color color, string family, FontStyle style, float scale, int size, int top, int height)
    {
        if (String.IsNullOrEmpty(value)) return;
        int padding = (int)Math.Round(12 * scale);
        var bounds = new Rectangle(padding, (int)Math.Round(top * scale), Math.Max(0, ClientSize.Width - 2 * padding), (int)Math.Round(height * scale));
        using (var font = new Font(family, size * scale, style, GraphicsUnit.Pixel))
            TextRenderer.DrawText(graphics, value, font, bounds, color,
                TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.VerticalCenter);
    }
}

internal static class NativeWindowInfo
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect rect, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    public static void EnableDpiAwareness() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }

    public static void RoundCorners(IntPtr window)
    {
        int rounded = 2;
        DwmSetWindowAttribute(window, 33, ref rounded, sizeof(int));
    }

    public static IntPtr ForegroundWindow()
    {
        IntPtr foreground = GetForegroundWindow();
        return foreground == IntPtr.Zero ? foreground : GetAncestor(foreground, 2);
    }

    public static bool IsCodex(IntPtr window)
    {
        if (window == IntPtr.Zero) return false;
        int processId;
        GetWindowThreadProcessId(window, out processId);
        if (processId == 0) return false;
        try
        {
            using (var process = Process.GetProcessById(processId))
            {
                string name = process.ProcessName.ToLowerInvariant();
                if (name == "codex" || name == "openai.codex") return true;
                return name == "chatgpt" && String.Equals(process.MainModule.FileVersionInfo.ProductName, "Codex", StringComparison.OrdinalIgnoreCase);
            }
        }
        catch (Exception)
        {
            return false;
        }
    }

    public static bool TryGetBounds(IntPtr window, out Rectangle bounds)
    {
        bounds = Rectangle.Empty;
        if (IsIconic(window)) return false;
        Rect rect;
        if (DwmGetWindowAttribute(window, 9, out rect, Marshal.SizeOf(typeof(Rect))) != 0 && !GetWindowRect(window, out rect)) return false;
        bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
        return bounds.Width > 0 && bounds.Height > 0;
    }

    public static float GetScale(IntPtr window)
    {
        uint dpi = GetDpiForWindow(window);
        return dpi == 0 ? 1f : dpi / 96f;
    }
}
