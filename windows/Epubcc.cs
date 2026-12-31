using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;

[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.7")]

class Epubcc : Form {
    readonly ListBox inputs = new ListBox { HorizontalScrollbar = true, SelectionMode = SelectionMode.MultiExtended };
    readonly TextBox destination = new TextBox { ReadOnly = true };
    readonly TextBox log = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical };
    readonly CheckBox context = new CheckBox { Text = "使用中文分詞改善繁簡轉換（實驗性）", Checked = true };
    readonly CheckBox filenames = new CheckBox { Text = "將輸出檔名轉為繁體" };
    readonly Button scan = new Button();
    string[] removals = new string[0];
    readonly Button start = new Button { Text = "開始轉換" };
    readonly Button open = new Button { Text = "開啟輸出資料夾", Enabled = false };
    readonly ComboBox mode, punct, chapters;
    string output;
    bool busy;

    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new Epubcc());
    }

    T Place<T>(T control, int x, int y, int w, int h) where T : Control {
        control.SetBounds(x, y, w, h);
        Controls.Add(control);
        return control;
    }

    ComboBox Choices(int x, int w, params string[] items) {
        var box = Place(new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList }, x, 236, w, 32);
        box.Items.AddRange(items);
        box.SelectedIndex = 0;
        return box;
    }

    public Epubcc() {
        SuspendLayout();
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScroll = true;
        Text = "epubcc  ·  繁字批量";
        Font = new Font("Microsoft JhengHei UI", 10);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        ClientSize = new Size(708, 592);
        AllowDrop = true;
        Place(new Button { Text = "加入檔案…" }, 16, 14, 112, 34).Click += delegate {
            using (var d = new OpenFileDialog { Multiselect = true, Filter = "TXT / EPUB|*.txt;*.epub" })
                if (d.ShowDialog(this) == DialogResult.OK) AddFiles(d.FileNames);
        };
        Place(new Button { Text = "加入資料夾…" }, 136, 14, 124, 34).Click += delegate {
            using (var d = new FolderBrowserDialog { Description = "選擇來源資料夾（包含子資料夾）" })
                if (d.ShowDialog(this) == DialogResult.OK) AddFiles(new[] { d.SelectedPath });
        };
        Place(new Button { Text = "移除選取" }, 268, 14, 100, 34).Click += delegate {
            if (inputs.SelectedIndex < 0) return;
            while (inputs.SelectedIndex >= 0) inputs.Items.RemoveAt(inputs.SelectedIndex);
            SetRemovals(new string[0]);
        };
        Place(new Button { Text = "清空清單" }, 376, 14, 100, 34).Click += delegate { inputs.Items.Clear(); SetRemovals(new string[0]); };
        Place(new Label { Text = "可拖入檔案或資料夾", TextAlign = ContentAlignment.MiddleRight }, 484, 14, 208, 34);
        Place(inputs, 16, 58, 676, 139);
        DragEnter += (s, e) => e.Effect = !busy && e.Data.GetDataPresent(DataFormats.FileDrop)
            ? DragDropEffects.Copy : DragDropEffects.None;
        DragDrop += (s, e) => {
            if (!busy) AddFiles((string[])e.Data.GetData(DataFormats.FileDrop), true);
        };

        Place(new Label { Text = "繁體模式" }, 16, 212, 200, 23);
        Place(new Label { Text = "標點與排版" }, 302, 212, 170, 23);
        Place(new Label { Text = "TXT 章節" }, 478, 212, 200, 23);
        mode = Choices(16, 276, "香港繁體（保留用詞）", "台灣正體（保留用詞）", "台灣繁體（轉換用詞）", "通用繁體（常見字形）");
        punct = Choices(302, 166, "橫排", "直排", "不改標點");
        chapters = Choices(478, 214, "自動偵測", "章節標題", "三十個省略號");
        Place(context, 16, 272, 370, 30);
        Place(filenames, 396, 272, 296, 30);
        Place(new Button { Text = "輸出位置…" }, 16, 310, 116, 32).Click += delegate {
            using (var d = new FolderBrowserDialog { SelectedPath = destination.Text })
                if (d.ShowDialog(this) == DialogResult.OK) destination.Text = d.SelectedPath;
        };
        destination.Text = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        Place(destination, 142, 313, 550, 29);
        Place(new Label { Text = "結果存入選定位置的 epubcc 資料夾。保留原檔，同名檔案會加上序號。" }, 16, 351, 676, 26);
        Place(start, 16, 383, 128, 36).Click += async delegate { await RunBatch(false); };
        AcceptButton = start;
        Place(open, 154, 383, 164, 36).Click += delegate {
            if (Directory.Exists(output)) Process.Start(new ProcessStartInfo(output) { UseShellExecute = true });
        };
        Place(scan, 328, 383, 364, 36).Click += async delegate { await RunBatch(true); };
        SetRemovals(new string[0]);
        Place(log, 16, 430, 676, 144);
        log.Text = "檔案只在本機處理。中文分詞仍可能誤判。";
        FormClosing += (s, e) => { if (busy) e.Cancel = true; };
        ResumeLayout(true);
    }

    DialogResult AskDrop(int count) {
        using (var dialog = new Form()) {
            dialog.SuspendLayout();
            dialog.AutoScaleDimensions = new SizeF(96, 96);
            dialog.AutoScaleMode = AutoScaleMode.Dpi;
            dialog.Text = "更新轉換清單";
            dialog.Font = Font;
            dialog.StartPosition = FormStartPosition.CenterParent;
            dialog.FormBorderStyle = FormBorderStyle.FixedDialog;
            dialog.ShowInTaskbar = dialog.MinimizeBox = dialog.MaximizeBox = false;
            dialog.ClientSize = new Size(416, 142);
            dialog.Controls.Add(new Label {
                Text = String.Format("清單已有 {0} 項。要如何加入拖入的 {1} 項？\r\n取代清單只會移除清單項目，不會刪除檔案。", inputs.Items.Count, count),
                Bounds = new Rectangle(18, 16, 380, 62)
            });
            var append = new Button { Text = "加入清單", DialogResult = DialogResult.Yes, Bounds = new Rectangle(18, 88, 120, 36) };
            var replace = new Button { Text = "取代清單", DialogResult = DialogResult.No, Bounds = new Rectangle(148, 88, 120, 36) };
            var cancel = new Button { Text = "取消", DialogResult = DialogResult.Cancel, Bounds = new Rectangle(278, 88, 120, 36) };
            dialog.Controls.AddRange(new Control[] { append, replace, cancel });
            dialog.AcceptButton = append;
            dialog.CancelButton = cancel;
            dialog.ResumeLayout(true);
            return dialog.ShowDialog(this);
        }
    }

    void AddFiles(string[] paths, bool dropped = false) {
        var incoming = paths.Where(p => Directory.Exists(p) || (File.Exists(p) &&
            (p.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) || p.EndsWith(".epub", StringComparison.OrdinalIgnoreCase))))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if (incoming.Length == 0) return;
        if (dropped && inputs.Items.Count > 0) {
            var choice = AskDrop(incoming.Length);
            if (choice == DialogResult.No) { inputs.Items.Clear(); SetRemovals(new string[0]); }
            else if (choice != DialogResult.Yes) return;
        }
        var known = new HashSet<string>(inputs.Items.Cast<string>(), StringComparer.OrdinalIgnoreCase);
        int before = inputs.Items.Count;
        inputs.BeginUpdate();
        try {
            foreach (var p in incoming) if (known.Add(p)) inputs.Items.Add(p);
        } finally {
            inputs.EndUpdate();
            if (inputs.Items.Count != before) SetRemovals(new string[0]);
        }
    }

    void SetRemovals(string[] phrases) {
        removals = phrases;
        scan.Text = "掃描重複廣告／浮水印（TXT）" + (phrases.Length > 0 ? " · 移除 " + phrases.Length + " 項" : "");
    }

    void Report(object sender, DataReceivedEventArgs e) {
        if (e.Data == null) return;
        BeginInvoke(new Action(() => {
            if (e.Data.StartsWith("輸出：", StringComparison.Ordinal)) output = e.Data.Substring(3);
            if (log.TextLength > 64000) log.Clear();
            log.AppendText(e.Data + Environment.NewLine);
        }));
    }

    async Task RunBatch(bool scanning) {
        if (busy || inputs.Items.Count == 0 || !Directory.Exists(destination.Text)) {
            log.Text = "請先加入檔案並選擇輸出位置。";
            return;
        }
        var json = new JavaScriptSerializer();
        var request = new[] {
            json.Serialize(removals),
            new[] { "hk", "tw", "twp", "t" }[mode.SelectedIndex],
            new[] { "horizontal", "vertical", "none" }[punct.SelectedIndex],
            new[] { "auto", "heading", "ellipsis" }[chapters.SelectedIndex],
            context.Checked ? "on" : "off", filenames.Checked ? "on" : "off", destination.Text
        }.Concat(inputs.Items.Cast<string>()).ToArray();
        busy = true;
        if (!scanning) output = null;
        foreach (Control c in Controls) c.Enabled = c == log;
        log.Clear();
        if (scanning) scan.Text = "掃描中…";
        else start.Text = "轉換中…";
        try {
            string dir = Path.Combine(Application.StartupPath, "runtime");
            var info = new ProcessStartInfo(Path.Combine(dir, "node.exe"), scanning ? "main.mjs scan" : "main.mjs") {
                WorkingDirectory = dir, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_ICU_DATA");
            using (var proc = new Process { StartInfo = info }) {
                proc.ErrorDataReceived += Report;
                proc.Start();
                var response = proc.StandardOutput.ReadToEndAsync();
                proc.BeginErrorReadLine();
                await Task.Run(() => {
                    using (var writer = new StreamWriter(proc.StandardInput.BaseStream, new UTF8Encoding(false)))
                        foreach (var line in request) writer.WriteLine(line);
                    proc.WaitForExit();
                });
                string data = await response;
                if (proc.ExitCode != 0) {
                    log.AppendText(scanning ? "掃描失敗，請查看上方訊息。\r\n" : "部分檔案未能轉換，請查看上方訊息。\r\n");
                } else if (scanning) {
                    var matches = json.Deserialize<Candidate[]>(data);
                    string libraryPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "epubcc", "phrases.txt");
                    using (var dialog = new RemovalDialog(matches, removals, libraryPath)) {
                        if (dialog.ShowDialog(this) == DialogResult.OK) SetRemovals(dialog.Phrases);
                    }
                    log.AppendText("找到 " + matches.Length + " 項，本批 TXT 將移除 " + removals.Length + " 項。\r\n");
                }
            }
        } catch (Exception e) {
            log.AppendText(e.Message);
        } finally {
            busy = false;
            foreach (Control c in Controls) c.Enabled = true;
            open.Enabled = Directory.Exists(output);
            start.Text = "開始轉換";
            SetRemovals(removals);
        }
    }
}
