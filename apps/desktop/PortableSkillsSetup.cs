// Portable Agent Skills auto-provisioning for Windows clean PCs (C# 5 / .NET Framework 4.8).
// Copies only bundled skills into user-scoped global roots and isolated XUTI engine data dirs.
using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace XutiDesktop {
static class PortableSkillsSetup {
    static readonly Regex SkillNameRegex = new Regex(@"\A[a-z0-9][a-z0-9-]{0,63}\z", RegexOptions.Compiled);
    static int warmupStarted;

    sealed class SyncStats {
        public int Copied;
        public int Unchanged;
        public int Skipped;
    }

    static string DefaultSourceRoot() {
        return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "skills");
    }

    static bool IsReparsePoint(string path) {
        try {
            FileAttributes attr = File.GetAttributes(path);
            return (attr & FileAttributes.ReparsePoint) != 0;
        } catch {
            return false;
        }
    }

    static bool SafeRelativePath(string rootFull, string candidateFull, out string relativePath) {
        relativePath = "";
        string prefix = rootFull.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!candidateFull.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return false;
        string rel = candidateFull.Substring(prefix.Length);
        if (String.IsNullOrEmpty(rel) || rel.Contains(":") || Path.IsPathRooted(rel)) return false;
        string[] parts = rel.Split(new char[] { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return false;
        for (int i = 0; i < parts.Length; i++) {
            if (parts[i] == "." || parts[i] == "..") return false;
        }
        relativePath = rel;
        return true;
    }

    static string Sha256File(string path) {
        using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, FileOptions.SequentialScan))
        using (var sha = SHA256.Create()) {
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }
    }

    static bool SameFileContent(string sourceFile, string targetFile) {
        if (!File.Exists(targetFile)) return false;
        if (IsReparsePoint(targetFile)) return false;
        var srcInfo = new FileInfo(sourceFile);
        var dstInfo = new FileInfo(targetFile);
        if (srcInfo.Length != dstInfo.Length) return false;
        return String.Equals(Sha256File(sourceFile), Sha256File(targetFile), StringComparison.Ordinal);
    }

    static void CollectFiles(string rootDir, string currentDir, List<string> result) {
        if (IsReparsePoint(currentDir)) return;
        string[] files = Directory.GetFiles(currentDir);
        for (int i = 0; i < files.Length; i++) {
            string f = files[i];
            if (!IsReparsePoint(f)) result.Add(f);
        }
        string[] dirs = Directory.GetDirectories(currentDir);
        for (int i = 0; i < dirs.Length; i++) {
            CollectFiles(rootDir, dirs[i], result);
        }
    }

    static void AtomicCopyFile(string sourceFile, string targetFile) {
        string parent = Path.GetDirectoryName(targetFile);
        if (!String.IsNullOrEmpty(parent) && !Directory.Exists(parent)) {
            Directory.CreateDirectory(parent);
        }
        string tempFile = targetFile + ".tmp-" + Guid.NewGuid().ToString("N");
        try {
            File.Copy(sourceFile, tempFile, true);
            if (File.Exists(targetFile)) {
                File.Replace(tempFile, targetFile, null, true);
            } else {
                File.Move(tempFile, targetFile);
            }
        } finally {
            try {
                if (File.Exists(tempFile)) File.Delete(tempFile);
            } catch {}
        }
    }

    static List<string> EnumerateBundledSkills(string sourceRoot) {
        var list = new List<string>();
        if (String.IsNullOrEmpty(sourceRoot) || !Directory.Exists(sourceRoot)) return list;
        if (IsReparsePoint(sourceRoot)) return list;
        string[] dirs = Directory.GetDirectories(sourceRoot);
        for (int i = 0; i < dirs.Length; i++) {
            string dir = dirs[i];
            if (IsReparsePoint(dir)) continue;
            string name = Path.GetFileName(dir);
            if (!SkillNameRegex.IsMatch(name)) continue;
            string skillMd = Path.Combine(dir, "SKILL.md");
            if (File.Exists(skillMd) && !IsReparsePoint(skillMd)) {
                list.Add(dir);
            }
        }
        list.Sort(StringComparer.OrdinalIgnoreCase);
        return list;
    }

    static bool SyncDirectory(string sourceSkillDir, string targetSkillDir, SyncStats stats) {
        string srcFull = Path.GetFullPath(sourceSkillDir);
        string dstFull = Path.GetFullPath(targetSkillDir);
        if (IsReparsePoint(srcFull)) {
            stats.Skipped++;
            return false;
        }
        if (Directory.Exists(dstFull) && IsReparsePoint(dstFull)) {
            stats.Skipped++;
            return false;
        }
        if (!Directory.Exists(dstFull)) {
            Directory.CreateDirectory(dstFull);
        }
        var files = new List<string>();
        CollectFiles(srcFull, srcFull, files);
        for (int i = 0; i < files.Count; i++) {
            string srcFile = Path.GetFullPath(files[i]);
            string rel;
            if (!SafeRelativePath(srcFull, srcFile, out rel)) {
                stats.Skipped++;
                continue;
            }
            string dstFile = Path.GetFullPath(Path.Combine(dstFull, rel));
            string dstRel;
            if (!SafeRelativePath(dstFull, dstFile, out dstRel)) {
                stats.Skipped++;
                continue;
            }
            if (File.Exists(dstFile) && IsReparsePoint(dstFile)) {
                stats.Skipped++;
                continue;
            }
            if (SameFileContent(srcFile, dstFile)) {
                stats.Unchanged++;
                continue;
            }
            AtomicCopyFile(srcFile, dstFile);
            stats.Copied++;
        }
        return true;
    }

    static SyncStats EnsureUserGlobalSkills(string userProfileOverride, string sourceRootOverride) {
        var stats = new SyncStats();
        string sourceRoot = String.IsNullOrEmpty(sourceRootOverride) ? DefaultSourceRoot() : sourceRootOverride;
        string profile = String.IsNullOrEmpty(userProfileOverride)
            ? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)
            : userProfileOverride;
        if (String.IsNullOrEmpty(profile)) return stats;
        var skills = EnumerateBundledSkills(sourceRoot);
        if (skills.Count == 0) return stats;

        string[] globalRoots = new string[] {
            Path.Combine(profile, ".gemini", "config", "skills"),
            Path.Combine(profile, ".codex", "skills"),
            Path.Combine(profile, ".agents", "skills")
        };
        for (int r = 0; r < globalRoots.Length; r++) {
            string rootDir = globalRoots[r];
            try {
                if (Directory.Exists(rootDir) && IsReparsePoint(rootDir)) {
                    stats.Skipped++;
                    continue;
                }
                for (int s = 0; s < skills.Count; s++) {
                    string srcDir = skills[s];
                    string skillName = Path.GetFileName(srcDir);
                    string targetDir = Path.Combine(rootDir, skillName);
                    try {
                        SyncDirectory(srcDir, targetDir, stats);
                    } catch {
                        stats.Skipped++;
                    }
                }
            } catch {
                stats.Skipped++;
            }
        }
        return stats;
    }

    static SyncStats SyncEngineDataDirInternal(string engine, string dataDir, string sourceRootOverride) {
        var stats = new SyncStats();
        if (String.IsNullOrEmpty(dataDir)) return stats;
        string sourceRoot = String.IsNullOrEmpty(sourceRootOverride) ? DefaultSourceRoot() : sourceRootOverride;
        var skills = EnumerateBundledSkills(sourceRoot);
        if (skills.Count == 0) return stats;

        string skillsRoot;
        if (String.Equals(engine, "codex", StringComparison.OrdinalIgnoreCase)) {
            skillsRoot = Path.Combine(dataDir, "skills");
        } else if (String.Equals(engine, "antigravity", StringComparison.OrdinalIgnoreCase)) {
            skillsRoot = Path.Combine(dataDir, "config", "skills");
        } else {
            return stats;
        }
        try {
            if (Directory.Exists(skillsRoot) && IsReparsePoint(skillsRoot)) {
                stats.Skipped++;
                return stats;
            }
            for (int s = 0; s < skills.Count; s++) {
                string srcDir = skills[s];
                string skillName = Path.GetFileName(srcDir);
                string targetDir = Path.Combine(skillsRoot, skillName);
                try {
                    SyncDirectory(srcDir, targetDir, stats);
                } catch {
                    stats.Skipped++;
                }
            }
        } catch {
            stats.Skipped++;
        }
        return stats;
    }

    public static void SyncEngineDataDir(string engine, string dataDir) {
        try {
            SyncEngineDataDirInternal(engine, dataDir, null);
        } catch {
            // Never block subscription engine startup because of skill sync.
        }
    }

    public static void Warmup() {
        if (Interlocked.CompareExchange(ref warmupStarted, 1, 0) != 0) return;
        Task.Run(delegate {
            try {
                EnsureUserGlobalSkills(null, null);
            } catch {
                // Silent best-effort warmup on clean PC.
            }
        });
    }

    public static string ReportLine() {
        string root = DefaultSourceRoot();
        var skills = EnumerateBundledSkills(root);
        if (skills.Count == 0) return "missing";
        var names = new List<string>();
        for (int i = 0; i < skills.Count; i++) {
            names.Add(Path.GetFileName(skills[i]));
        }
        return skills.Count + " bundled (" + String.Join(", ", names.ToArray()) + ")";
    }

    public static int SelfTest() {
        string temp = Path.Combine(Path.GetTempPath(), "XutiPortableSkills-" + Guid.NewGuid().ToString("N"));
        try {
            string fakeSrc = Path.Combine(temp, "src-skills");
            string goodSkill = Path.Combine(fakeSrc, "fashion-stylist");
            string goodSub = Path.Combine(goodSkill, "references");
            string badNameDir = Path.Combine(fakeSrc, "Invalid_Name");
            string codexData = Path.Combine(temp, "codex-data");
            string agyData = Path.Combine(temp, "agy-data");
            string fakeProfile = Path.Combine(temp, "profile");
            Directory.CreateDirectory(goodSub);
            Directory.CreateDirectory(badNameDir);
            File.WriteAllText(Path.Combine(goodSkill, "SKILL.md"), "---\nname: fashion-stylist\n---\n# Test");
            File.WriteAllText(Path.Combine(goodSub, "rule.md"), "rule-v1");
            File.WriteAllText(Path.Combine(badNameDir, "SKILL.md"), "bad");

            // Seed an unrelated user skill that must be preserved.
            string otherSkillDir = Path.Combine(fakeProfile, ".codex", "skills", "other-user-skill");
            Directory.CreateDirectory(otherSkillDir);
            string otherSkillFile = Path.Combine(otherSkillDir, "SKILL.md");
            File.WriteAllText(otherSkillFile, "keep-me");

            // 1. Clean PC full sync to all 3 global roots.
            SyncStats first = EnsureUserGlobalSkills(fakeProfile, fakeSrc);
            if (first.Copied != 6) throw new Exception("Expected 6 copied files on clean profile, got " + first.Copied);
            if (!File.Exists(Path.Combine(fakeProfile, ".gemini", "config", "skills", "fashion-stylist", "references", "rule.md")))
                throw new Exception("Missing Antigravity synced file");
            if (!File.Exists(Path.Combine(fakeProfile, ".codex", "skills", "fashion-stylist", "SKILL.md")))
                throw new Exception("Missing Codex synced file");
            if (!File.Exists(Path.Combine(fakeProfile, ".agents", "skills", "fashion-stylist", "SKILL.md")))
                throw new Exception("Missing .agents synced file");
            if (Directory.Exists(Path.Combine(fakeProfile, ".codex", "skills", "Invalid_Name")))
                throw new Exception("Invalid skill directory name was not rejected");
            if (File.ReadAllText(otherSkillFile) != "keep-me")
                throw new Exception("Unrelated user skill was modified");

            // 2. Second run must be idempotent (0 writes).
            SyncStats second = EnsureUserGlobalSkills(fakeProfile, fakeSrc);
            if (second.Copied != 0 || second.Unchanged != 6)
                throw new Exception("Expected idempotent 0 copies on repeat run, got copied=" + second.Copied);

            // 3. Tamper and delete repair.
            string targetRule = Path.Combine(fakeProfile, ".codex", "skills", "fashion-stylist", "references", "rule.md");
            File.WriteAllText(targetRule, "tampered");
            File.Delete(Path.Combine(fakeProfile, ".gemini", "config", "skills", "fashion-stylist", "SKILL.md"));
            SyncStats repair = EnsureUserGlobalSkills(fakeProfile, fakeSrc);
            if (repair.Copied != 2) throw new Exception("Expected 2 repaired files, got " + repair.Copied);
            if (File.ReadAllText(targetRule) != "rule-v1") throw new Exception("Tampered file was not repaired");

            // 4. Isolated engine data dir sync.
            SyncStats codexSync = SyncEngineDataDirInternal("codex", codexData, fakeSrc);
            SyncStats agySync = SyncEngineDataDirInternal("antigravity", agyData, fakeSrc);
            if (codexSync.Copied != 2 || !File.Exists(Path.Combine(codexData, "skills", "fashion-stylist", "SKILL.md")))
                throw new Exception("Codex private data dir sync failed");
            if (agySync.Copied != 2 || !File.Exists(Path.Combine(agyData, "config", "skills", "fashion-stylist", "SKILL.md")))
                throw new Exception("Antigravity private data dir sync failed");

            // 5. Reject path traversal.
            string escaped;
            if (SafeRelativePath(goodSkill, Path.GetFullPath(Path.Combine(goodSkill, "..", "evil.txt")), out escaped))
                throw new Exception("Path traversal was not rejected");

            // 6. Verify bundled skills exist next to the compiled executable during build self-test.
            string defaultRoot = DefaultSourceRoot();
            if (Directory.Exists(defaultRoot)) {
                var bundled = EnumerateBundledSkills(defaultRoot);
                var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (int i = 0; i < bundled.Count; i++) names.Add(Path.GetFileName(bundled[i]));
                if (!names.Contains("fashion-stylist") || !names.Contains("create-xuti-ecommerce-images"))
                    throw new Exception("Bundled portable skills missing required entries");
            }

            Console.WriteLine("PortableSkills: clean sync, preserve unrelated, idempotency, repair, engine isolation and path guards passed.");
            return 0;
        } finally {
            try { if (Directory.Exists(temp)) Directory.Delete(temp, true); } catch {}
        }
    }
}
}
