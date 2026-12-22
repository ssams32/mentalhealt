using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public class MhisFillStep { public string Action; public string Label; public string Value; }

public class MhisFillJob { public string Title; public List<MhisFillStep> Steps = new List<MhisFillStep>(); }

public class MhisHelperRefused : Exception { public MhisHelperRefused(string message) : base(message) { } }

public static class MhisFillClient {
    const int TimeoutMs = 5000;

    static string Call(string method, string url, string headerName, string headerValue) {
        var request = (HttpWebRequest)WebRequest.Create(url);
        request.Method = method;
        request.Timeout = TimeoutMs;
        request.ReadWriteTimeout = TimeoutMs;
        request.Headers[headerName] = headerValue;
        if (method == "POST") request.ContentLength = 0;
        try {
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
        } catch (WebException e) {
            var response = e.Response as HttpWebResponse;
            if (response == null || response.StatusCode != HttpStatusCode.Unauthorized) throw;
            using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8)) throw new MhisHelperRefused(reader.ReadToEnd());
        }
    }

    public static string Exchange(string baseUrl, string code) { return Call("POST", baseUrl + "/api/mhis/helper/session", "X-Helper-Code", code).Trim(); }

    public static MhisFillJob Fetch(string baseUrl, string session) { return Parse(Call("GET", baseUrl + "/api/mhis/helper/job", "X-Helper-Session", session)); }

    static string Decode(string value) { return Encoding.UTF8.GetString(Convert.FromBase64String(value)); }

    public static MhisFillJob Parse(string body) {
        var lines = body.Replace("\r", "").Split('\n');
        if (lines.Length < 2 || lines[0] != "JOB") return null;
        var job = new MhisFillJob { Title = Decode(lines[1]) };
        for (int i = 2; i < lines.Length; i++) {
            var parts = lines[i].Split('\t');
            if (parts.Length != 3) continue;
            job.Steps.Add(new MhisFillStep { Action = parts[0], Label = Decode(parts[1]), Value = Decode(parts[2]) });
        }
        return job;
    }
}

public static class MhisKeys {
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

    [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    const uint KeyUp = 0x0002;
    const uint Unicode = 0x0004;
    static readonly int[] Modifiers = { 0x10, 0x11, 0x12, 0x5B, 0x5C };

    static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }

    static void Send(List<INPUT> keys) { var all = keys.ToArray(); SendInput((uint)all.Length, all, Marshal.SizeOf(typeof(INPUT))); }

    public static string ForegroundProcess() {
        try {
            uint pid;
            GetWindowThreadProcessId(GetForegroundWindow(), out pid);
            return Process.GetProcessById((int)pid).ProcessName;
        } catch (Exception) { return ""; }
    }

    public static void WaitForModifiersReleased() {
        for (int waited = 0; waited < 1500; waited += 30) {
            bool held = false;
            foreach (var key in Modifiers) if ((GetAsyncKeyState(key) & 0x8000) != 0) held = true;
            if (!held) return;
            Thread.Sleep(30);
        }
    }

    public static void Type(string text) {
        var keys = new List<INPUT>();
        foreach (char c in text) { keys.Add(Key(0, c, Unicode)); keys.Add(Key(0, c, Unicode | KeyUp)); }
        Send(keys);
    }

    public static void Paste(string text) {
        string previous = Clipboard.ContainsText() ? Clipboard.GetText() : null;
        var data = new DataObject();
        data.SetData(DataFormats.UnicodeText, text);
        data.SetData("ExcludeClipboardContentFromMonitorProcessing", new MemoryStream(BitConverter.GetBytes(0)));
        data.SetData("CanIncludeInClipboardHistory", new MemoryStream(BitConverter.GetBytes(0)));
        data.SetData("CanUploadToCloudClipboard", new MemoryStream(BitConverter.GetBytes(0)));
        Clipboard.SetDataObject(data, true, 5, 100);
        Send(new List<INPUT> { Key(0x11, 0, 0), Key(0x56, 0, 0), Key(0x56, 0, KeyUp), Key(0x11, 0, KeyUp) });
        Thread.Sleep(150);
        if (previous != null) Clipboard.SetText(previous); else Clipboard.Clear();
    }

    public static void Tab() { Send(new List<INPUT> { Key(0x09, 0, 0), Key(0x09, 0, KeyUp) }); }
}

public class MhisFillForm : Form {
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint mods, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    const int HotkeyMessage = 0x0312;
    const int NextField = 1, AllFields = 2, StopJob = 3;
    const int StepPauseMs = 120;

    readonly string baseUrl;
    readonly string session;
    readonly Label title = new Label();
    readonly Label upcoming = new Label();
    readonly Label status = new Label();
    readonly RadioButton typeMode = new RadioButton { Text = "직접 입력", Checked = true, AutoSize = true };
    readonly RadioButton pasteMode = new RadioButton { Text = "붙여넣기", AutoSize = true };
    readonly CheckBox notepadTest = new CheckBox { Text = "메모장에서 시험", AutoSize = true };
    readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer { Interval = 2000 };
    MhisFillJob job;
    int next;
    bool ended;

    public MhisFillForm(string baseUrl, string session) {
        this.baseUrl = baseUrl;
        this.session = session;
        Text = "MHIS 채우기 도우미";
        Font = new Font("Malgun Gothic", 10f);
        TopMost = true;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        ClientSize = new Size(440, 260);
        StartPosition = FormStartPosition.Manual;
        var area = Screen.PrimaryScreen.WorkingArea;
        Location = new Point(area.Right - Width - 16, area.Bottom - Height - 16);

        var keys = new Label { Dock = DockStyle.Bottom, Height = 46, ForeColor = Color.DimGray,
            Text = "F8: 한 칸 채우기   F9: 멈춤 칸까지 모두 채우기   F10: 그만두기\n저장 단추는 누르지 않습니다. 확인 후 직접 저장하세요." };
        var options = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 32 };
        options.Controls.AddRange(new Control[] { typeMode, pasteMode, notepadTest });
        title.Dock = DockStyle.Top; title.Height = 28; title.Font = new Font(Font, FontStyle.Bold);
        upcoming.Dock = DockStyle.Top; upcoming.Height = 44;
        status.Dock = DockStyle.Fill; status.ForeColor = Color.DarkBlue;
        Controls.Add(status);
        Controls.Add(upcoming);
        Controls.Add(title);
        Controls.Add(options);
        Controls.Add(keys);
        Padding = new Padding(10);

        poll.Tick += delegate { Poll(); };
        Waiting("의뢰대장에서 대상자를 열고 \"MHIS에 채우기\"를 누르세요.");
    }

    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        bool ok = RegisterHotKey(Handle, 1, 0, 0x77) & RegisterHotKey(Handle, 2, 0, 0x78) & RegisterHotKey(Handle, 3, 0, 0x79);
        if (!ok) Say("F8·F9·F10을 다른 프로그램이 쓰고 있어 단축키가 일부 동작하지 않을 수 있습니다.");
        poll.Start();
    }

    protected override void OnFormClosed(FormClosedEventArgs e) {
        poll.Stop();
        for (int id = 1; id <= 3; id++) UnregisterHotKey(Handle, id);
        job = null;
        base.OnFormClosed(e);
    }

    protected override void WndProc(ref Message m) {
        if (m.Msg == HotkeyMessage) {
            int id = m.WParam.ToInt32();
            if (id == NextField) FillNext();
            else if (id == AllFields) { while (FillNext()) Thread.Sleep(StepPauseMs); }
            else if (id == StopJob) { job = null; Waiting("그만두었습니다. 이미 들어간 칸은 그대로 있습니다."); }
            return;
        }
        base.WndProc(ref m);
    }

    void Poll() {
        if (job != null || ended) return;
        try {
            var fetched = MhisFillClient.Fetch(baseUrl, session);
            if (fetched == null || fetched.Steps.Count == 0) return;
            job = fetched;
            next = 0;
            System.Media.SystemSounds.Asterisk.Play();
            Show("준비됐습니다. MHIS 화면의 첫 칸을 누른 뒤 F8(한 칸) 또는 F9(모두)를 누르세요.");
        } catch (MhisHelperRefused refused) {
            ended = true;
            poll.Stop();
            Waiting(refused.Message);
        } catch (Exception) {
            Say("서버에 연결하지 못했습니다. 잠시 뒤 다시 시도합니다.");
        }
    }

    bool TargetInFront() {
        string name = MhisKeys.ForegroundProcess();
        return name.StartsWith("MiPlatform", StringComparison.OrdinalIgnoreCase)
            || (notepadTest.Checked && name.Equals("notepad", StringComparison.OrdinalIgnoreCase));
    }

    bool FillNext() {
        if (job == null) { Say("채울 내용이 없습니다. 의뢰대장에서 \"MHIS에 채우기\"를 먼저 누르세요."); return false; }
        if (!TargetInFront()) { Say("MHIS 창이 맨 앞에 있지 않아 입력하지 않았습니다. MHIS의 칸을 누른 뒤 다시 눌러 주세요."); return false; }
        MhisKeys.WaitForModifiersReleased();
        var step = job.Steps[next];
        if (step.Action == "manual") {
            next++;
            if (next >= job.Steps.Count) { Finish(); return false; }
            Show("\"" + step.Label + "\"은(는) 직접 입력하거나 고르세요. 끝나면 Tab으로 다음 칸에 커서를 두고 F8 또는 F9를 누르세요.");
            return false;
        }
        if (step.Action == "fill" && step.Value.Length > 0) {
            if (pasteMode.Checked) MhisKeys.Paste(step.Value); else MhisKeys.Type(step.Value);
            Thread.Sleep(60);
        }
        MhisKeys.Tab();
        next++;
        if (next >= job.Steps.Count) { Finish(); return false; }
        Show("\"" + step.Label + "\" 칸을 채웠습니다.");
        return true;
    }

    void Finish() {
        job = null;
        System.Media.SystemSounds.Asterisk.Play();
        Waiting("모두 채웠습니다. 내용을 눈으로 확인한 뒤 MHIS에서 직접 저장하세요.");
    }

    void Show(string message) {
        title.Text = job.Title;
        var step = job.Steps[next];
        string what = step.Action == "manual" ? "직접 입력" : step.Action == "skip" ? "건너뜀" : (step.Value.Length > 0 ? step.Value : "(값 없음, 건너뜀)");
        upcoming.Text = "다음 칸 (" + (next + 1) + "/" + job.Steps.Count + "): " + step.Label + " → " + what;
        Say(message);
    }

    void Waiting(string message) { title.Text = "기다리는 중"; upcoming.Text = ""; Say(message); }

    void Say(string message) { status.Text = message; }
}

public static class MhisFillApp {
    public static void Run(string baseUrl, string code) {
        Application.EnableVisualStyles();
        string session;
        try {
            session = MhisFillClient.Exchange(baseUrl, code);
        } catch (Exception e) {
            MessageBox.Show("도우미를 시작하지 못했습니다.\n" + e.Message, "MHIS 채우기 도우미");
            return;
        }
        Application.Run(new MhisFillForm(baseUrl, session));
    }
}
