// .NET Framework 4.8 / C# 5. L1 通用本机 UI 技能模板缓存（仅缓存非敏感相对坐标锚点，绝不保存截图或凭据）。
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace XutiDesktop {
static class DesktopSkillCache {
    const long EntryTtlMs = 14L * 24L * 60L * 60L * 1000L;
    const int MaxEntries = 64;
    static readonly object Sync = new object();
    static readonly Regex DangerousKeyword = new Regex(
        @"javascript:|data:text/html|(?im)^\s*(?:powershell|pwsh|cmd(?:\.exe)?|bash|wscript|cscript|mshta|curl|wget)(?:\s|$)|(?:密码|验证码|转账|付款|支付|下单|删除|卸载|格式化|发送给|发消息|rm\s+-rf)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);
    static readonly Regex BlockedProcessPattern = new Regex(
        @"^(?:explorer|wxwork|wechat|weixin|cmd|powershell|pwsh|conhost|windowsterminal|regedit|taskmgr|mmc|keepass|1password|bitwarden|xutidesktop)$",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);
    static readonly Regex SearchIntentPattern = new Regex(
        @"(?:搜索|搜一下|搜一首|查找|找一下|播放|放一首|放首|点播|听一下|来一首|播一下)\s*[「“""《『]?(?<kw>[^」”""》』,，。；;！!？?\r\n]{1,40})[」”""》』]?",
        RegexOptions.Compiled);
    static readonly Regex AppPrefixNoise = new Regex(
        @"(?:在|打开|启动|进入|切换到)?\s*(?:汽水音乐|网易云音乐|QQ\s*音乐|qqmusic|cloudmusic|sodamusic|哔哩哔哩|b站|bilibili|酷狗音乐|酷我音乐|音乐播放器|音乐)\s*(?:里|中|上)?\s*[，,、]?\s*(?:然后|再|并|帮我|请)?",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    sealed class SkillAnchorEntry {
        public string Key;
        public int X;
        public int Y;
        public double AspectRatio;
        public string ElementRole;
        public string ElementName;
        public int SuccessCount;
        public int FailureCount;
        public long UpdatedAtUtcMs;
    }

    static string customFilePath;
    static Dictionary<string, SkillAnchorEntry> cachedEntries;

    static string CacheFilePath() {
        if (!String.IsNullOrEmpty(customFilePath)) return customFilePath;
        string dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "XutiDesktopAssistant");
        return Path.Combine(dir, "skill-cache.json");
    }

    static string NormalizeProcess(string appName) {
        if (String.IsNullOrWhiteSpace(appName)) return "";
        string value = appName.Trim().ToLowerInvariant();
        if (value.EndsWith(".exe", StringComparison.Ordinal)) {
            value = value.Substring(0, value.Length - 4);
        }
        value = Regex.Replace(value, @"[^a-z0-9_.-]", "");
        return value;
    }

    static bool IsAllowedProcess(string processKey) {
        if (String.IsNullOrEmpty(processKey)) return false;
        if (BlockedProcessPattern.IsMatch(processKey)) return false;
        return true;
    }

    static Dictionary<string, SkillAnchorEntry> EnsureLoadedLocked() {
        if (cachedEntries != null) return cachedEntries;
        cachedEntries = new Dictionary<string, SkillAnchorEntry>(StringComparer.Ordinal);
        string path = CacheFilePath();
        try {
            if (!File.Exists(path)) return cachedEntries;
            string raw = File.ReadAllText(path);
            if (String.IsNullOrWhiteSpace(raw) || raw.Length > 262144) return cachedEntries;
            var serializer = new JavaScriptSerializer { MaxJsonLength = 262144, RecursionLimit = 8 };
            var root = serializer.DeserializeObject(raw) as object[];
            if (root == null) return cachedEntries;
            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            foreach (object obj in root) {
                var d = obj as Dictionary<string, object>;
                if (d == null) continue;
                string key = S(d, "key");
                if (String.IsNullOrEmpty(key)) continue;
                long updated = ToLong(d, "updatedAtUtcMs");
                if (updated <= 0 || nowMs - updated > EntryTtlMs) continue;
                int x = ToInt(d, "x", -1);
                int y = ToInt(d, "y", -1);
                if (x < 0 || x > 1000 || y < 0 || y > 1000) continue;
                double ratio = ToDouble(d, "aspectRatio", 0.0);
                if (ratio < 0.2 || ratio > 5.0) continue;
                cachedEntries[key] = new SkillAnchorEntry {
                    Key = key,
                    X = x,
                    Y = y,
                    AspectRatio = ratio,
                    ElementRole = S(d, "elementRole"),
                    ElementName = S(d, "elementName"),
                    SuccessCount = Math.Max(0, ToInt(d, "successCount", 1)),
                    FailureCount = Math.Max(0, ToInt(d, "failureCount", 0)),
                    UpdatedAtUtcMs = updated
                };
            }
        } catch {
            // 缓存读取失败时保持空集合，绝不阻塞自动化主流程
            cachedEntries = new Dictionary<string, SkillAnchorEntry>(StringComparer.Ordinal);
        }
        return cachedEntries;
    }

    static void PersistLocked() {
        string path = CacheFilePath();
        try {
            string dir = Path.GetDirectoryName(path);
            if (!String.IsNullOrEmpty(dir) && !Directory.Exists(dir)) {
                Directory.CreateDirectory(dir);
            }
            var list = cachedEntries.Values
                .OrderByDescending(e => e.UpdatedAtUtcMs)
                .Take(MaxEntries)
                .Select(e => new Dictionary<string, object> {
                    { "key", e.Key },
                    { "x", e.X },
                    { "y", e.Y },
                    { "aspectRatio", Math.Round(e.AspectRatio, 4) },
                    { "elementRole", e.ElementRole ?? "" },
                    { "elementName", e.ElementName ?? "" },
                    { "successCount", e.SuccessCount },
                    { "failureCount", e.FailureCount },
                    { "updatedAtUtcMs", e.UpdatedAtUtcMs }
                })
                .ToArray();
            var serializer = new JavaScriptSerializer { MaxJsonLength = 262144 };
            File.WriteAllText(path, serializer.Serialize(list));
        } catch {
            // 忽略只读目录等非致命写盘异常
        }
    }

    static string S(Dictionary<string, object> d, string k) {
        object v;
        if (d == null || !d.TryGetValue(k, out v) || v == null) return "";
        return Convert.ToString(v) ?? "";
    }
    static int ToInt(Dictionary<string, object> d, string k, int fallback) {
        object v;
        if (d == null || !d.TryGetValue(k, out v) || v == null) return fallback;
        try { return Convert.ToInt32(v); } catch { return fallback; }
    }
    static long ToLong(Dictionary<string, object> d, string k) {
        object v;
        if (d == null || !d.TryGetValue(k, out v) || v == null) return 0;
        try { return Convert.ToInt64(v); } catch { return 0; }
    }
    static double ToDouble(Dictionary<string, object> d, string k, double fallback) {
        object v;
        if (d == null || !d.TryGetValue(k, out v) || v == null) return fallback;
        try { return Convert.ToDouble(v); } catch { return fallback; }
    }

    /// <summary>从指令中安全提取纯搜索/播放关键词，含敏感词或控制字符时返回 false。</summary>
    public static bool TryExtractSearchIntent(string instruction, string appName, out string keyword) {
        keyword = "";
        if (String.IsNullOrWhiteSpace(instruction)) return false;
        string cleaned = instruction.Trim();
        if (cleaned.Length > 200) return false;
        if (DangerousKeyword.IsMatch(cleaned)) return false;
        // 去除常见“打开汽水音乐，”前缀便于精确匹配搜索或播放关键词
        cleaned = AppPrefixNoise.Replace(cleaned, " ");
        var match = SearchIntentPattern.Match(cleaned);
        if (!match.Success) return false;
        string kw = match.Groups["kw"].Value.Trim();
        // 去掉尾部无意义语气词
        kw = Regex.Replace(kw, @"\s*(?:这首歌|这首|歌曲|音乐|一下|吧|啊|呀)$", "").Trim();
        if (kw.Length < 1 || kw.Length > 40) return false;
        if (kw.Any(c => Char.IsControl(c))) return false;
        if (DangerousKeyword.IsMatch(kw)) return false;
        keyword = kw;
        return true;
    }

    /// <summary>尝试命中 L1 技能模板并生成 4 步确定性搜索 batch 提案。</summary>
    public static bool TryBuildSearchProposal(
        string appName,
        Rectangle inputBounds,
        List<SomElementSnapshot> som,
        string instruction,
        HashSet<string> usedKeys,
        out Dictionary<string, object> action,
        out string skillKey) {
        action = null;
        skillKey = "";
        string processKey = NormalizeProcess(appName);
        if (!IsAllowedProcess(processKey)) return false;
        if (inputBounds.Width < 100 || inputBounds.Height < 100) return false;
        string keyword;
        if (!TryExtractSearchIntent(instruction, appName, out keyword)) return false;
        string key = processKey + ":search_box";
        if (usedKeys != null && usedKeys.Contains(key)) return false;

        double currentRatio = (double)inputBounds.Width / inputBounds.Height;
        int clickX, clickY;
        lock (Sync) {
            var map = EnsureLoadedLocked();
            SkillAnchorEntry entry;
            if (!map.TryGetValue(key, out entry)) return false;
            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (nowMs - entry.UpdatedAtUtcMs > EntryTtlMs) {
                map.Remove(key);
                PersistLocked();
                return false;
            }
            if (entry.AspectRatio <= 0 || Math.Abs(currentRatio - entry.AspectRatio) / entry.AspectRatio > 0.25) {
                return false;
            }
            clickX = entry.X;
            clickY = entry.Y;
        }

        // 若本帧 SoM 中在历史锚点附近存在 Edit/Search 控件，微调对齐实时中心点
        if (som != null && som.Count > 0) {
            SomElementSnapshot best = null;
            double bestDist = 60.0;
            for (int i = 0; i < som.Count; i++) {
                var el = som[i];
                string role = el.Role ?? "";
                if (role.IndexOf("Edit", StringComparison.OrdinalIgnoreCase) < 0 &&
                    role.IndexOf("Search", StringComparison.OrdinalIgnoreCase) < 0) continue;
                double cx = el.X + el.W / 2.0;
                double cy = el.Y + el.H / 2.0;
                double dist = Math.Sqrt(Math.Pow(cx - clickX, 2) + Math.Pow(cy - clickY, 2));
                if (dist <= bestDist) {
                    bestDist = dist;
                    best = el;
                }
            }
            if (best != null) {
                clickX = Math.Max(0, Math.Min(1000, best.X + best.W / 2));
                clickY = Math.Max(0, Math.Min(1000, best.Y + best.H / 2));
            }
        }

        var steps = new object[] {
            new Dictionary<string, object> {
                { "kind", "click" }, { "x", clickX }, { "y", clickY }, { "button", "left" }, { "description", "定位搜索框" }
            },
            new Dictionary<string, object> {
                { "kind", "key" }, { "key", "CTRL_A" }, { "description", "清空搜索框" }
            },
            new Dictionary<string, object> {
                { "kind", "type" }, { "text", keyword }, { "description", "输入「" + keyword + "」" }
            },
            new Dictionary<string, object> {
                { "kind", "key" }, { "key", "ENTER" }, { "description", "提交搜索" }
            }
        };
        action = new Dictionary<string, object> {
            { "kind", "batch" },
            { "steps", steps },
            { "description", "快捷搜索「" + keyword + "」" }
        };
        skillKey = key;
        return true;
    }

    static bool TryResolveClickNorm(Dictionary<string, object> step, Shot shot, out int nx, out int ny, out string role, out string name) {
        nx = -1; ny = -1; role = ""; name = "";
        if (step == null) return false;
        string kind = S(step, "kind");
        if (kind == "click") {
            nx = ToInt(step, "x", -1);
            ny = ToInt(step, "y", -1);
            return nx >= 0 && nx <= 1000 && ny >= 0 && ny <= 1000;
        }
        if ((kind == "click_element" || kind == "type_element") && shot != null && shot.SomElements != null) {
            int elId = ToInt(step, "elementId", 0);
            var matched = shot.SomElements.FirstOrDefault(e => e.Id == elId);
            if (matched != null) {
                nx = Math.Max(0, Math.Min(1000, matched.X + matched.W / 2));
                ny = Math.Max(0, Math.Min(1000, matched.Y + matched.H / 2));
                role = matched.Role ?? "";
                name = matched.Name ?? "";
                return true;
            }
            if (kind == "click_element") {
                nx = ToInt(step, "x", -1);
                ny = ToInt(step, "y", -1);
                return nx >= 0 && nx <= 1000 && ny >= 0 && ny <= 1000;
            }
        }
        return false;
    }

    /// <summary>在 L2 视觉规划成功执行搜索类操作后，沉淀应用搜索框相对坐标锚点。</summary>
    public static void ObserveActionSuccess(
        string appName,
        Rectangle inputBounds,
        Dictionary<string, object> executedAction,
        Shot shot,
        Dictionary<string, object> prevAction,
        string prevApp) {
        if (executedAction == null || inputBounds.Width < 100 || inputBounds.Height < 100) return;
        string processKey = NormalizeProcess(appName);
        if (!IsAllowedProcess(processKey)) return;

        int nx = -1, ny = -1;
        string role = "", name = "";
        string kind = S(executedAction, "kind");
        bool learned = false;

        // 模式 1：batch 中包含 click/click_element + type/type_element + ENTER
        if (kind == "batch") {
            object rawSteps;
            if (executedAction.TryGetValue("steps", out rawSteps) && rawSteps is object[]) {
                var steps = ((object[])rawSteps).Select(s => s as Dictionary<string, object>).Where(s => s != null).ToList();
                bool hasType = steps.Any(s => S(s, "kind") == "type" || S(s, "kind") == "type_element");
                bool hasEnter = steps.Any(s => (S(s, "kind") == "key" && S(s, "key") == "ENTER") ||
                    (S(s, "kind") == "type_element" && s.ContainsKey("submit") && Object.Equals(s["submit"], true)));
                var clickStep = steps.FirstOrDefault(s => S(s, "kind") == "click" || S(s, "kind") == "click_element" || S(s, "kind") == "type_element");
                if (hasType && hasEnter && clickStep != null && TryResolveClickNorm(clickStep, shot, out nx, out ny, out role, out name)) {
                    learned = true;
                }
            }
        }
        // 模式 2：type_element 且 submit == true
        else if (kind == "type_element" && executedAction.ContainsKey("submit") && Object.Equals(executedAction["submit"], true)) {
            if (TryResolveClickNorm(executedAction, shot, out nx, out ny, out role, out name)) {
                learned = true;
            }
        }
        // 模式 3：两连步（上一步点击且描述含“搜索”，当前步输入文本）
        else if (kind == "type" && prevAction != null && String.Equals(NormalizeProcess(prevApp), processKey, StringComparison.Ordinal)) {
            string prevKind = S(prevAction, "kind");
            string prevDesc = S(prevAction, "description");
            if ((prevKind == "click" || prevKind == "click_element") && prevDesc.IndexOf("搜索", StringComparison.Ordinal) >= 0) {
                if (TryResolveClickNorm(prevAction, shot, out nx, out ny, out role, out name)) {
                    learned = true;
                }
            }
        }

        if (!learned || nx < 0 || ny < 0) return;
        double ratio = (double)inputBounds.Width / inputBounds.Height;
        string key = processKey + ":search_box";
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (Sync) {
            var map = EnsureLoadedLocked();
            SkillAnchorEntry entry;
            if (!map.TryGetValue(key, out entry)) {
                entry = new SkillAnchorEntry { Key = key, SuccessCount = 0, FailureCount = 0 };
                map[key] = entry;
            }
            entry.X = Math.Max(0, Math.Min(1000, nx));
            entry.Y = Math.Max(0, Math.Min(1000, ny));
            entry.AspectRatio = ratio;
            entry.ElementRole = role;
            entry.ElementName = name.Length > 60 ? name.Substring(0, 60) : name;
            entry.SuccessCount += 1;
            entry.FailureCount = 0;
            entry.UpdatedAtUtcMs = nowMs;
            PersistLocked();
        }
    }

    /// <summary>帧差未变化或执行失败时立刻淘汰指定技能缓存条目，无缝回退 L2 视觉兜底。</summary>
    public static void Invalidate(string skillKey) {
        if (String.IsNullOrEmpty(skillKey)) return;
        lock (Sync) {
            var map = EnsureLoadedLocked();
            if (map.Remove(skillKey)) {
                PersistLocked();
            }
        }
    }

    public static int SelfTest() {
        string tempFile = Path.Combine(Path.GetTempPath(), "xuti-skill-cache-test-" + Guid.NewGuid().ToString("N") + ".json");
        string savedPath = customFilePath;
        try {
            customFilePath = tempFile;
            lock (Sync) { cachedEntries = null; }

            var bounds = new Rectangle(0, 0, 1280, 720);
            var batchLearned = new Dictionary<string, object> {
                { "kind", "batch" },
                { "description", "搜索并回车" },
                { "steps", new object[] {
                    new Dictionary<string, object> { { "kind", "click" }, { "x", 320 }, { "y", 42 }, { "button", "left" }, { "description", "点搜索框" } },
                    new Dictionary<string, object> { { "kind", "type" }, { "text", "爱你" }, { "description", "输入爱你" } },
                    new Dictionary<string, object> { { "kind", "key" }, { "key", "ENTER" }, { "description", "回车搜索" } }
                } }
            };
            ObserveActionSuccess("SodaMusic.exe", bounds, batchLearned, null, null, "");
            if (!File.Exists(tempFile)) throw new Exception("Skill cache failed to persist");

            // 模拟重启重新加载
            lock (Sync) { cachedEntries = null; }
            Dictionary<string, object> proposed;
            string hitKey;
            var used = new HashSet<string>(StringComparer.Ordinal);
            if (!TryBuildSearchProposal("SodaMusic.exe", bounds, null, "打开汽水音乐，播放好久不见", used, out proposed, out hitKey))
                throw new Exception("Skill cache failed to hit learned app anchor");
            if (hitKey != "sodamusic:search_box" || S(proposed, "kind") != "batch")
                throw new Exception("Skill cache proposal format mismatch");
            var arr = (object[])proposed["steps"];
            if (arr.Length != 4 || S((Dictionary<string, object>)arr[2], "text") != "好久不见")
                throw new Exception("Skill cache extracted wrong keyword");
            Native.ValidateAction(proposed);

            // 验证 SoM 实时对齐
            var som = new List<SomElementSnapshot> {
                new SomElementSnapshot { Id = 1, Role = "Edit", Name = "搜索", X = 300, Y = 30, W = 100, H = 30 }
            };
            if (!TryBuildSearchProposal("SodaMusic.exe", bounds, som, "播放晴天", used, out proposed, out hitKey))
                throw new Exception("Skill cache failed with SoM hint");
            var firstClick = (Dictionary<string, object>)((object[])proposed["steps"])[0];
            if (ToInt(firstClick, "x", 0) != 350 || ToInt(firstClick, "y", 0) != 45)
                throw new Exception("Skill cache did not snap to nearby SoM Edit control");

            // 验证宽高比偏差 >25% 拒绝
            if (TryBuildSearchProposal("SodaMusic.exe", new Rectangle(0, 0, 500, 900), null, "播放晴天", used, out proposed, out hitKey))
                throw new Exception("Skill cache should reject mismatched aspect ratio");

            // 验证同一任务防重复命中
            used.Add("sodamusic:search_box");
            if (TryBuildSearchProposal("SodaMusic.exe", bounds, null, "播放晴天", used, out proposed, out hitKey))
                throw new Exception("Skill cache should not repeat used key in same task");

            // 验证黑名单进程与危险词拒绝
            used.Clear();
            string kw;
            if (TryExtractSearchIntent("搜索 powershell -enc abc", "sodamusic", out kw))
                throw new Exception("Skill cache accepted dangerous search keyword");
            if (TryExtractSearchIntent("搜索我的密码", "sodamusic", out kw))
                throw new Exception("Skill cache accepted sensitive password keyword");
            ObserveActionSuccess("explorer.exe", bounds, batchLearned, null, null, "");
            if (TryBuildSearchProposal("explorer.exe", bounds, null, "搜索文件", used, out proposed, out hitKey))
                throw new Exception("Skill cache must not cache explorer process");

            // 验证 Invalidate 立即淘汰
            Invalidate("sodamusic:search_box");
            if (TryBuildSearchProposal("SodaMusic.exe", bounds, null, "播放晴天", used, out proposed, out hitKey))
                throw new Exception("Skill cache failed to invalidate entry");

            Console.WriteLine("Desktop skill cache self-test: passed");
            return 0;
        } catch (Exception ex) {
            Console.WriteLine("Desktop skill cache self-test failed: " + ex.Message);
            return 1;
        } finally {
            customFilePath = savedPath;
            lock (Sync) { cachedEntries = null; }
            try { if (File.Exists(tempFile)) File.Delete(tempFile); } catch { }
        }
    }
}
}
