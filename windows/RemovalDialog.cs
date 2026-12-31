using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Windows.Forms;

public class Candidate {
    public string text { get; set; }
    public string confidence { get; set; }
    public string snippet { get; set; }
    public int fileCount { get; set; }
    public int totalCount { get; set; }
}

class RemovalDialog : Form {
    readonly ListView list = new ListView {
        View = View.Details, CheckBoxes = true, FullRowSelect = true,
        MultiSelect = false, HideSelection = false, HeaderStyle = ColumnHeaderStyle.Nonclickable
    };
    readonly TextBox preview = new TextBox { ReadOnly = true, Multiline = true, ScrollBars = ScrollBars.Vertical };
    readonly TextBox custom = new TextBox();
    readonly TextBox library = new TextBox { Multiline = true, ScrollBars = ScrollBars.Vertical };
    readonly CheckBox useLibrary = new CheckBox { Text = "本批次也移除下方字詞（每行一項）" };
    readonly Label count = new Label();
    readonly string libraryPath;

    public string[] Phrases { get; private set; }

    string[] CheckedPhrases() {
        return list.CheckedItems.Cast<ListViewItem>().Select(i => ((Candidate)i.Tag).text).ToArray();
    }

    void AddRow(Candidate c, bool selected) {
        var label = c.confidence == "high" ? "高機率" : c.confidence == "custom" ? "自訂" : "待確認";
        var item = new ListViewItem(new[] { c.text, label, c.totalCount + " 次", c.fileCount + " 檔" });
        item.Tag = c;
        item.Checked = selected;
        list.Items.Add(item);
    }

    void AddManual() {
        var phrase = custom.Text.Trim();
        if (phrase.Length == 0) return;
        var item = list.Items.Cast<ListViewItem>().FirstOrDefault(i => i.Text == phrase);
        if (item == null) {
            AddRow(new Candidate { text = phrase, confidence = "custom" }, true);
            item = list.Items[list.Items.Count - 1];
        }
        item.Checked = true;
        item.Selected = true;
        item.EnsureVisible();
        custom.Clear();
        UpdateCount();
    }

    void UpdateCount() {
        count.Text = String.Format("候選 {0} 項，已勾選 {1} 項", list.Items.Count, list.CheckedItems.Count);
    }

    Button ActionButton(string title, int x, int y, int width, Action click) {
        var button = new Button { Text = title, Bounds = new Rectangle(x, y, width, 32) };
        button.Click += delegate { click(); };
        Controls.Add(button);
        return button;
    }

    public RemovalDialog(Candidate[] matches, string[] selected, string path) {
        SuspendLayout();
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScroll = true;
        Font = new Font("Microsoft JhengHei UI", 10);
        Text = "TXT 廣告與浮水印";
        StartPosition = FormStartPosition.CenterParent;
        MinimizeBox = MaximizeBox = false;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        ClientSize = new Size(720, 594);
        libraryPath = path;

        count.Bounds = new Rectangle(16, 21, 298, 25);
        Controls.Add(count);
        ActionButton("全選高機率項目", 328, 12, 148, delegate {
            foreach (ListViewItem item in list.Items)
                if (((Candidate)item.Tag).confidence == "high") item.Checked = true;
        });
        ActionButton("全部取消", 486, 12, 101, delegate {
            foreach (ListViewItem item in list.Items) item.Checked = false;
            useLibrary.Checked = false;
        });
        ActionButton("複製到下方", 597, 12, 107, delegate {
            library.Lines = library.Lines.Concat(CheckedPhrases()).Distinct().ToArray();
        });

        list.Bounds = new Rectangle(16, 54, 688, 196);
        list.Columns.Add("勾選要移除的字詞");
        list.Columns.Add("分類");
        list.Columns.Add("出現次數");
        list.Columns.Add("檔案數");
        // WinForms scales the ListView but not its initial column widths.
        list.ClientSizeChanged += delegate {
            var width = list.ClientSize.Width;
            list.Columns[0].Width = width * 60 / 100;
            list.Columns[1].Width = width * 13 / 100;
            list.Columns[2].Width = width * 14 / 100;
            list.Columns[3].Width = width * 13 / 100;
        };
        list.SelectedIndexChanged += delegate {
            if (list.SelectedItems.Count == 0) return;
            var c = (Candidate)list.SelectedItems[0].Tag;
            preview.Text = c.text + (String.IsNullOrEmpty(c.snippet) || c.snippet == c.text ? "" : "\r\n上下文：" + c.snippet);
        };
        list.ItemChecked += delegate { UpdateCount(); };
        var pending = new HashSet<string>(selected);
        foreach (var c in matches) AddRow(c, pending.Remove(c.text));
        foreach (var text in pending) AddRow(new Candidate { text = text, confidence = "custom" }, true);
        preview.Bounds = new Rectangle(16, 258, 688, 62);
        preview.Text = matches.Length == 0 ? "沒有偵測到重複項目，可手動加入字詞。" : "點選一行可查看上下文。請先確認不是正文，再勾選要從本批 TXT 移除的字詞。";
        Controls.AddRange(new Control[] { list, preview });
        Controls.Add(new Label { Text = "手動新增", Bounds = new Rectangle(16, 337, 84, 25) });
        custom.Bounds = new Rectangle(102, 332, 494, 28);
        custom.KeyDown += (s, e) => { if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; AddManual(); } };
        Controls.Add(custom);
        ActionButton("加入", 606, 329, 98, AddManual);

        useLibrary.Bounds = new Rectangle(16, 371, 395, 30);
        library.Bounds = new Rectangle(16, 410, 688, 94);
        if (File.Exists(path)) library.Lines = File.ReadAllLines(path, Encoding.UTF8);
        Controls.AddRange(new Control[] { useLibrary, library });
        ActionButton("儲存字詞庫到本機", 518, 370, 186, delegate {
            try {
                Directory.CreateDirectory(Path.GetDirectoryName(libraryPath));
                File.WriteAllLines(libraryPath, LibraryPhrases(), new UTF8Encoding(false));
                MessageBox.Show(this, "字詞庫已儲存到本機。", Text);
            } catch (Exception ex) { MessageBox.Show(this, ex.Message, Text); }
        });
        Controls.Add(new Label {
            Text = "只套用至本批 TXT。按「儲存字詞庫到本機」才會保留清單。",
            Bounds = new Rectangle(16, 533, 448, 44)
        });
        ActionButton("套用至本批", 474, 532, 124, delegate {
            Phrases = CheckedPhrases().Concat(useLibrary.Checked ? LibraryPhrases() : new string[0]).Distinct().ToArray();
            DialogResult = DialogResult.OK;
        });
        CancelButton = ActionButton("取消", 608, 532, 96, delegate { DialogResult = DialogResult.Cancel; });
        UpdateCount();
        ResumeLayout(true);
    }

    string[] LibraryPhrases() {
        return library.Lines.Select(s => s.Trim()).Where(s => s.Length > 0).Distinct().ToArray();
    }
}
