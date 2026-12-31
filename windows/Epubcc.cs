using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

class Epubcc : Form {
    readonly ListBox inputs = new ListBox { HorizontalScrollbar = true, SelectionMode = SelectionMode.MultiExtended };
    readonly TextBox destination = new TextBox { ReadOnly = true };
    readonly TextBox log = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical };
    readonly CheckBox context = new CheckBox { Text = "使用中文分詞改善繁簡轉換（實驗性）", Checked = true };
    readonly CheckBox filenames = new CheckBox { Text = "將輸出檔名轉為繁體" };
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
            while (inputs.SelectedIndex >= 0) inputs.Items.RemoveAt(inputs.SelectedIndex);
        };
        Place(new Label { Text = "也可拖入 TXT、EPUB 或資料夾", TextAlign = ContentAlignment.MiddleRight }, 370, 14, 322, 34);
        Place(inputs, 16, 58, 676, 139);
        DragEnter += (s, e) => e.Effect = !busy && e.Data.GetDataPresent(DataFormats.FileDrop)
            ? DragDropEffects.Copy : DragDropEffects.None;
        DragDrop += (s, e) => AddFiles((string[])e.Data.GetData(DataFormats.FileDrop));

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
        Place(new Label { Text = "每次建立新資料夾，保留原檔。包含子資料夾，略過已由 epubcc 轉換的 EPUB。" }, 16, 351, 676, 26);
        Place(start, 16, 383, 128, 36).Click += async delegate { await ConvertFiles(); };
        AcceptButton = start;
        Place(open, 154, 383, 164, 36).Click += delegate {
            if (Directory.Exists(output)) Process.Start(new ProcessStartInfo(output) { UseShellExecute = true });
        };
        Place(log, 16, 430, 676, 144);
        log.Text = "檔案只在本機處理。中文分詞仍可能誤判。";
        FormClosing += (s, e) => { if (busy) e.Cancel = true; };
    }

    void AddFiles(string[] paths) {
        foreach (var p in paths) {
            var ext = Path.GetExtension(p).ToLowerInvariant();
            if ((Directory.Exists(p) || ext == ".txt" || ext == ".epub") && !inputs.Items.Contains(p))
                inputs.Items.Add(p);
        }
    }

    void Report(object sender, DataReceivedEventArgs e) {
        if (e.Data == null) return;
        BeginInvoke(new Action(() => {
            if (e.Data.StartsWith("輸出：", StringComparison.Ordinal)) output = e.Data.Substring(3);
            if (log.TextLength > 64000) log.Clear();
            log.AppendText(e.Data + Environment.NewLine);
        }));
    }

    async Task ConvertFiles() {
        if (busy || inputs.Items.Count == 0 || !Directory.Exists(destination.Text)) {
            log.Text = "請先加入檔案並選擇輸出位置。";
            return;
        }
        var request = new[] {
            new[] { "hk", "tw", "twp", "t" }[mode.SelectedIndex],
            new[] { "horizontal", "vertical", "none" }[punct.SelectedIndex],
            new[] { "auto", "heading", "ellipsis" }[chapters.SelectedIndex],
            context.Checked ? "on" : "off", filenames.Checked ? "on" : "off", destination.Text
        }.Concat(inputs.Items.Cast<string>()).ToArray();
        busy = true;
        output = null;
        foreach (Control c in Controls) c.Enabled = c == log;
        log.Clear();
        start.Text = "轉換中…";
        try {
            string dir = Path.Combine(Application.StartupPath, "runtime");
            var info = new ProcessStartInfo(Path.Combine(dir, "node.exe"), "main.mjs") {
                WorkingDirectory = dir, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_ICU_DATA");
            using (var proc = new Process { StartInfo = info }) {
                proc.OutputDataReceived += Report;
                proc.ErrorDataReceived += Report;
                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                await Task.Run(() => {
                    using (var writer = new StreamWriter(proc.StandardInput.BaseStream, new UTF8Encoding(false)))
                        foreach (var line in request) writer.WriteLine(line);
                    proc.WaitForExit();
                });
                if (proc.ExitCode != 0) log.AppendText("部分檔案未能轉換，請查看上方訊息。\r\n");
            }
        } catch (Exception e) {
            log.AppendText(e.Message);
        } finally {
            busy = false;
            foreach (Control c in Controls) c.Enabled = true;
            open.Enabled = Directory.Exists(output);
            start.Text = "開始轉換";
        }
    }
}
