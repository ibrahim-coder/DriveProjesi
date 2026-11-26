using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.StaticFiles;

public record Credentials(string? Username, string? Password);
public record FolderReq(string? Path, string? Name);
public record RenameReq(string? Path, string? NewName);
public record PathsReq(string[]? Paths);
public record MoveReq(string[]? Paths, string? Dest);
public record ShareReq(string? Path);
public record Item(string Name, string Path, bool IsDir, long Size, DateTime Modified);

public class User
{
    public string Id { get; set; } = "";
    public string Username { get; set; } = "";
    public string Hash { get; set; } = "";
    public string Salt { get; set; } = "";
    public DateTime Created { get; set; }
}

public class Share
{
    public string Token { get; set; } = "";
    public string UserId { get; set; } = "";
    public string Path { get; set; } = "";
}

public class UserStore
{
    private readonly string _file;
    private readonly object _lock = new();
    private readonly List<User> _users;
    private static readonly Regex NameRx = new(@"^[a-zA-Z0-9_.\-]{3,32}$");

    public UserStore(string dir)
    {
        Directory.CreateDirectory(dir);
        _file = Path.Combine(dir, "users.json");
        _users = File.Exists(_file)
            ? JsonSerializer.Deserialize<List<User>>(File.ReadAllText(_file)) ?? new()
            : new();
    }

    public int Count { get { lock (_lock) return _users.Count; } }

    public User? Find(string name)
    {
        lock (_lock)
            return _users.FirstOrDefault(u => u.Username.Equals(name, StringComparison.OrdinalIgnoreCase));
    }

    public (User? User, string? Error) Create(string? name, string? pass)
    {
        name = (name ?? "").Trim();
        if (!NameRx.IsMatch(name)) return (null, "Kullanıcı adı 3-32 karakter olmalı (harf, rakam, . _ - kullanılabilir).");
        if ((pass ?? "").Length < 8) return (null, "Şifre en az 8 karakter olmalı.");
        lock (_lock)
        {
            if (_users.Any(u => u.Username.Equals(name, StringComparison.OrdinalIgnoreCase)))
                return (null, "Bu kullanıcı adı zaten alınmış.");
            var salt = RandomNumberGenerator.GetBytes(16);
            var user = new User
            {
                Id = Guid.NewGuid().ToString("N"),
                Username = name,
                Salt = Convert.ToBase64String(salt),
                Hash = Convert.ToBase64String(HashPassword(pass!, salt)),
                Created = DateTime.UtcNow
            };
            _users.Add(user);
            File.WriteAllText(_file, JsonSerializer.Serialize(_users));
            return (user, null);
        }
    }

    public bool Verify(User u, string pass)
    {
        var calc = HashPassword(pass, Convert.FromBase64String(u.Salt));
        return CryptographicOperations.FixedTimeEquals(calc, Convert.FromBase64String(u.Hash));
    }

    private static byte[] HashPassword(string pass, byte[] salt) =>
        Rfc2898DeriveBytes.Pbkdf2(pass, salt, 210_000, HashAlgorithmName.SHA256, 32);
}

public class ShareStore
{
    private readonly string _file;
    private readonly object _lock = new();
    private readonly List<Share> _shares;

    public ShareStore(string dir)
    {
        Directory.CreateDirectory(dir);
        _file = Path.Combine(dir, "shares.json");
        _shares = File.Exists(_file)
            ? JsonSerializer.Deserialize<List<Share>>(File.ReadAllText(_file)) ?? new()
            : new();
    }

    private void Save() => File.WriteAllText(_file, JsonSerializer.Serialize(_shares));

    public Share? Find(string token)
    {
        lock (_lock) return _shares.FirstOrDefault(s => s.Token == token);
    }

    public string GetOrCreate(string userId, string path)
    {
        lock (_lock)
        {
            var s = _shares.FirstOrDefault(x => x.UserId == userId && x.Path == path);
            if (s == null)
            {
                s = new Share
                {
                    Token = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant(),
                    UserId = userId,
                    Path = path
                };
                _shares.Add(s);
                Save();
            }
            return s.Token;
        }
    }

    public void Remove(string userId, string path)
    {
        lock (_lock) { if (_shares.RemoveAll(s => s.UserId == userId && s.Path == path) > 0) Save(); }
    }

    public void RemovePrefix(string userId, string path)
    {
        lock (_lock)
        {
            if (_shares.RemoveAll(s => s.UserId == userId && (s.Path == path || s.Path.StartsWith(path + "/"))) > 0) Save();
        }
    }

    public void MovePrefix(string userId, string oldPath, string newPath)
    {
        lock (_lock)
        {
            var changed = false;
            foreach (var s in _shares.Where(s => s.UserId == userId))
            {
                if (s.Path == oldPath) { s.Path = newPath; changed = true; }
                else if (s.Path.StartsWith(oldPath + "/")) { s.Path = newPath + s.Path[oldPath.Length..]; changed = true; }
            }
            if (changed) Save();
        }
    }
}

public class LoginLimiter
{
    private static readonly TimeSpan Window = TimeSpan.FromMinutes(10);
    private readonly ConcurrentDictionary<string, (int Count, DateTime Start)> _d = new();

    public bool IsBlocked(string key)
    {
        if (!_d.TryGetValue(key, out var v)) return false;
        if (DateTime.UtcNow - v.Start > Window) { _d.TryRemove(key, out _); return false; }
        return v.Count >= 5;
    }

    public void Fail(string key) =>
        _d.AddOrUpdate(key, (1, DateTime.UtcNow),
            (_, v) => DateTime.UtcNow - v.Start > Window ? (1, DateTime.UtcNow) : (v.Count + 1, v.Start));

    public void Reset(string key) => _d.TryRemove(key, out _);
}

public class StorageService
{
    private static readonly FileExtensionContentTypeProvider Mime = new();
    public string Root { get; }
    public long Quota { get; }

    public StorageService(string root, long quota)
    {
        Root = root;
        Quota = quota;
        Directory.CreateDirectory(root);
    }

    public static string Norm(string? p) =>
        string.Join('/', (p ?? "").Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries));

    public static string Join(string a, string b) => a.Length == 0 ? b : a + "/" + b;

    public string UserRoot(string uid) => Path.GetFullPath(Path.Combine(Root, uid));

    /// Kullanıcının kendi klasörü dışına çıkmayı engelleyen güvenli yol çözümleyici.
    public string? Resolve(string uid, string? rel)
    {
        var root = UserRoot(uid);
        var norm = Norm(rel);
        if (norm.Split('/').Any(s => s == ".." || s == ".")) return null;
        var full = Path.GetFullPath(Path.Combine(root, norm.Replace('/', Path.DirectorySeparatorChar)));
        if (full != root && !full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.Ordinal)) return null;
        return full;
    }

    public static bool ValidName(string? n) =>
        !string.IsNullOrWhiteSpace(n) && n.Length <= 200 && n != "." && n != ".." &&
        n.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 && n.IndexOfAny(new[] { '/', '\\', ':' }) < 0 &&
        n.TrimEnd('.', ' ') == n && n.TrimStart() == n;

    public static string SafeName(string name)
    {
        var n = Path.GetFileName(name.Replace('\\', '/'));
        foreach (var c in Path.GetInvalidFileNameChars().Concat(new[] { ':' })) n = n.Replace(c, '_');
        n = n.TrimEnd('.', ' ').TrimStart();
        return n.Length == 0 ? "dosya" : (n.Length > 200 ? n[..200] : n);
    }

    public static string Unique(string dir, string name)
    {
        var path = Path.Combine(dir, name);
        if (!File.Exists(path) && !Directory.Exists(path)) return path;
        var stem = Path.GetFileNameWithoutExtension(name);
        var ext = Path.GetExtension(name);
        for (var i = 1; ; i++)
        {
            var p = Path.Combine(dir, $"{stem} ({i}){ext}");
            if (!File.Exists(p) && !Directory.Exists(p)) return p;
        }
    }

    public static long DirSize(string dir)
    {
        try
        {
            return new DirectoryInfo(dir)
                .EnumerateFiles("*", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true })
                .Sum(f => f.Length);
        }
        catch { return 0; }
    }

    public long? FreeSpace()
    {
        try
        {
            var d = DriveInfo.GetDrives()
                .Where(x => x.IsReady && Root.StartsWith(x.Name, StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(x => x.Name.Length).FirstOrDefault();
            return d?.AvailableFreeSpace;
        }
        catch { return null; }
    }

    public static string ContentType(string file) =>
        Mime.TryGetContentType(file, out var t) ? t : "application/octet-stream";

    /// Tarayıcıda çalışabilecek türleri (html, svg...) düz metin olarak sunar (XSS koruması).
    public static string SafeContentType(string file)
    {
        var t = ContentType(file);
        return t is "text/html" or "application/xhtml+xml" or "image/svg+xml" or "text/xml" or "application/xml"
            ? "text/plain; charset=utf-8" : t;
    }

    public static Item ToItem(FileSystemInfo f, string rel) =>
        new(f.Name, rel, f is DirectoryInfo, f is FileInfo fi ? fi.Length : 0, f.LastWriteTimeUtc);
}
