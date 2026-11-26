using System.IO.Compression;
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.HttpOverrides;

var builder = WebApplication.CreateBuilder(args);
var cfg = builder.Configuration;
var contentRoot = builder.Environment.ContentRootPath;

var storageDir = Path.GetFullPath(cfg["Storage:Root"] ?? "data/files", contentRoot);
var metaDir = Path.GetFullPath(cfg["Storage:DataRoot"] ?? "data/meta", contentRoot);
var quotaGb = cfg.GetValue<double>("Storage:QuotaGB");
var quota = quotaGb > 0 ? (long)(quotaGb * 1024L * 1024L * 1024L) : 0L;
var allowRegistration = cfg.GetValue<bool>("AllowRegistration", true);

builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = null);
builder.Services.Configure<FormOptions>(o =>
{
    o.MultipartBodyLengthLimit = long.MaxValue;
    o.ValueLengthLimit = int.MaxValue;
});
builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    o.KnownNetworks.Clear();
    o.KnownProxies.Clear();
});

builder.Services.AddSingleton(new StorageService(storageDir, quota));
builder.Services.AddSingleton(new UserStore(metaDir));
builder.Services.AddSingleton(new ShareStore(metaDir));
builder.Services.AddSingleton<LoginLimiter>();

builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(o =>
    {
        o.Cookie.Name = "depom.auth";
        o.Cookie.HttpOnly = true;
        o.Cookie.SameSite = SameSiteMode.Strict;
        o.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
        o.ExpireTimeSpan = TimeSpan.FromDays(14);
        o.SlidingExpiration = true;
        o.Events.OnRedirectToLogin = c => { c.Response.StatusCode = 401; return Task.CompletedTask; };
        o.Events.OnRedirectToAccessDenied = c => { c.Response.StatusCode = 403; return Task.CompletedTask; };
    });
builder.Services.AddAuthorization();

var app = builder.Build();

app.UseForwardedHeaders();
app.Use(async (ctx, next) =>
{
    ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
    ctx.Response.Headers["X-Frame-Options"] = "SAMEORIGIN";
    ctx.Response.Headers["Referrer-Policy"] = "same-origin";
    await next();
});
app.UseDefaultFiles();
app.UseStaticFiles();
app.UseAuthentication();
app.UseAuthorization();

// ---------- yardımcılar ----------
string Uid(HttpContext c) => c.User.FindFirstValue(ClaimTypes.NameIdentifier)!;

IResult Err(string msg, int code = 400) => Results.Json(new { error = msg }, statusCode: code);

IResult ZipDir(string dir, string name)
{
    var tmp = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".zip");
    ZipFile.CreateFromDirectory(dir, tmp, CompressionLevel.Fastest, true);
    var fs = new FileStream(tmp, FileMode.Open, FileAccess.Read, FileShare.Read, 81920,
        FileOptions.DeleteOnClose | FileOptions.Asynchronous);
    return Results.Stream(fs, "application/zip", name + ".zip");
}

async Task SignInUser(HttpContext c, User u)
{
    var id = new ClaimsIdentity(new[]
    {
        new Claim(ClaimTypes.NameIdentifier, u.Id),
        new Claim(ClaimTypes.Name, u.Username)
    }, CookieAuthenticationDefaults.AuthenticationScheme);
    await c.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, new ClaimsPrincipal(id),
        new AuthenticationProperties { IsPersistent = true });
}

// ---------- kimlik doğrulama ----------
var api = app.MapGroup("/api");

api.MapPost("/auth/register", async (HttpContext c, Credentials cr, UserStore users, StorageService st) =>
{
    if (!allowRegistration && users.Count > 0) return Err("Yeni kayıt şu anda kapalı.", 403);
    var (user, error) = users.Create(cr.Username, cr.Password);
    if (user == null) return Err(error ?? "Kayıt yapılamadı.");
    Directory.CreateDirectory(st.UserRoot(user.Id));
    await SignInUser(c, user);
    return Results.Ok(new { ok = true });
});

api.MapPost("/auth/login", async (HttpContext c, Credentials cr, UserStore users, LoginLimiter lim) =>
{
    var name = (cr.Username ?? "").Trim();
    var key = (c.Connection.RemoteIpAddress?.ToString() ?? "?") + "|" + name.ToLowerInvariant();
    if (lim.IsBlocked(key)) return Err("Çok fazla hatalı deneme. Birkaç dakika sonra tekrar deneyin.", 429);
    var u = users.Find(name);
    if (u == null || !users.Verify(u, cr.Password ?? ""))
    {
        lim.Fail(key);
        return Err("Kullanıcı adı veya şifre hatalı.");
    }
    lim.Reset(key);
    await SignInUser(c, u);
    return Results.Ok(new { ok = true });
});

api.MapPost("/auth/logout", async (HttpContext c) =>
{
    await c.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
    return Results.Ok(new { ok = true });
});

var secured = api.MapGroup("").RequireAuthorization();

secured.MapGet("/auth/me", (HttpContext c, StorageService st) =>
{
    var uid = Uid(c);
    Directory.CreateDirectory(st.UserRoot(uid));
    return Results.Ok(new
    {
        username = c.User.Identity?.Name,
        used = StorageService.DirSize(st.UserRoot(uid)),
        quota = st.Quota,
        free = st.FreeSpace()
    });
});

// ---------- dosya işlemleri ----------
secured.MapGet("/files", (HttpContext c, StorageService st, string? path) =>
{
    var dir = st.Resolve(Uid(c), path);
    if (dir == null || !Directory.Exists(dir)) return Err("Klasör bulunamadı.", 404);
    var rel = StorageService.Norm(path);
    var items = new DirectoryInfo(dir).EnumerateFileSystemInfos()
        .Select(f => StorageService.ToItem(f, StorageService.Join(rel, f.Name))).ToList();
    return Results.Ok(new { items });
});

secured.MapGet("/search", (HttpContext c, StorageService st, string? q) =>
{
    q = (q ?? "").Trim();
    if (q.Length == 0) return Results.Ok(new { items = Array.Empty<Item>() });
    var root = st.UserRoot(Uid(c));
    if (!Directory.Exists(root)) return Results.Ok(new { items = Array.Empty<Item>() });
    var items = new DirectoryInfo(root)
        .EnumerateFileSystemInfos("*", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true })
        .Where(f => f.Name.Contains(q, StringComparison.CurrentCultureIgnoreCase))
        .Take(200)
        .Select(f => StorageService.ToItem(f, Path.GetRelativePath(root, f.FullName).Replace('\\', '/')))
        .ToList();
    return Results.Ok(new { items });
});

secured.MapPost("/folders", (HttpContext c, StorageService st, FolderReq r) =>
{
    var parent = st.Resolve(Uid(c), r.Path);
    if (parent == null || !Directory.Exists(parent)) return Err("Klasör bulunamadı.", 404);
    var name = (r.Name ?? "").Trim();
    if (!StorageService.ValidName(name)) return Err("Geçersiz klasör adı.");
    var target = Path.Combine(parent, name);
    if (File.Exists(target) || Directory.Exists(target)) return Err("Bu isimde bir öğe zaten var.", 409);
    Directory.CreateDirectory(target);
    return Results.Ok(new { ok = true });
});

secured.MapPost("/upload", async (HttpContext c, StorageService st, string? path) =>
{
    if (!c.Request.HasFormContentType) return Err("Geçersiz istek.");
    var uid = Uid(c);
    var dir = st.Resolve(uid, path);
    if (dir == null || !Directory.Exists(dir)) return Err("Klasör bulunamadı.", 404);

    var form = await c.Request.ReadFormAsync();
    if (st.Quota > 0)
    {
        var remaining = st.Quota - StorageService.DirSize(st.UserRoot(uid));
        if (form.Files.Sum(f => f.Length) > remaining) return Err("Depolama alanınız yetersiz.", 413);
    }
    else
    {
        var free = st.FreeSpace();
        if (free.HasValue && form.Files.Sum(f => f.Length) > free.Value) return Err("Diskte yeterli boş alan yok.", 413);
    }

    foreach (var f in form.Files)
    {
        var dest = StorageService.Unique(dir, StorageService.SafeName(f.FileName));
        await using var fs = new FileStream(dest, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true);
        await f.CopyToAsync(fs);
    }
    return Results.Ok(new { ok = true });
});

secured.MapGet("/download", (HttpContext c, StorageService st, string? path) =>
{
    var full = st.Resolve(Uid(c), path);
    if (full == null) return Err("Bulunamadı.", 404);
    if (Directory.Exists(full))
    {
        if (full == st.UserRoot(Uid(c))) return Err("Kök klasör indirilemez.");
        return ZipDir(full, Path.GetFileName(full));
    }
    if (!File.Exists(full)) return Err("Dosya bulunamadı.", 404);
    return Results.File(full, StorageService.ContentType(full), Path.GetFileName(full), enableRangeProcessing: true);
});

secured.MapGet("/preview", (HttpContext c, StorageService st, string? path) =>
{
    var full = st.Resolve(Uid(c), path);
    if (full == null || !File.Exists(full)) return Err("Dosya bulunamadı.", 404);
    return Results.File(full, StorageService.SafeContentType(full), enableRangeProcessing: true);
});

secured.MapPost("/rename", (HttpContext c, StorageService st, ShareStore shares, RenameReq r) =>
{
    var uid = Uid(c);
    var src = st.Resolve(uid, r.Path);
    if (src == null || src == st.UserRoot(uid) || !(File.Exists(src) || Directory.Exists(src))) return Err("Öğe bulunamadı.", 404);
    var newName = (r.NewName ?? "").Trim();
    if (!StorageService.ValidName(newName)) return Err("Geçersiz ad.");
    var dest = Path.Combine(Path.GetDirectoryName(src)!, newName);
    if (!string.Equals(src, dest, StringComparison.Ordinal))
    {
        if ((File.Exists(dest) || Directory.Exists(dest)) && !string.Equals(src, dest, StringComparison.OrdinalIgnoreCase))
            return Err("Bu isimde bir öğe zaten var.", 409);
        if (Directory.Exists(src)) Directory.Move(src, dest); else File.Move(src, dest);
        var oldRel = StorageService.Norm(r.Path);
        var parentRel = oldRel.Contains('/') ? oldRel[..oldRel.LastIndexOf('/')] : "";
        shares.MovePrefix(uid, oldRel, StorageService.Join(parentRel, newName));
    }
    return Results.Ok(new { ok = true });
});

secured.MapPost("/delete", (HttpContext c, StorageService st, ShareStore shares, PathsReq r) =>
{
    var uid = Uid(c);
    var count = 0;
    foreach (var p in r.Paths ?? Array.Empty<string>())
    {
        var full = st.Resolve(uid, p);
        if (full == null || full == st.UserRoot(uid)) continue;
        if (Directory.Exists(full)) Directory.Delete(full, true);
        else if (File.Exists(full)) File.Delete(full);
        else continue;
        shares.RemovePrefix(uid, StorageService.Norm(p));
        count++;
    }
    return Results.Ok(new { deleted = count });
});

secured.MapPost("/move", (HttpContext c, StorageService st, ShareStore shares, MoveReq r) =>
{
    var uid = Uid(c);
    var destDir = st.Resolve(uid, r.Dest);
    if (destDir == null || !Directory.Exists(destDir)) return Err("Hedef klasör bulunamadı.", 404);
    var destRel = StorageService.Norm(r.Dest);
    var moved = 0;
    foreach (var p in r.Paths ?? Array.Empty<string>())
    {
        var src = st.Resolve(uid, p);
        if (src == null || src == st.UserRoot(uid)) continue;
        var isDir = Directory.Exists(src);
        if (!isDir && !File.Exists(src)) continue;
        if (isDir && (destDir == src || destDir.StartsWith(src + Path.DirectorySeparatorChar)))
            return Err("Bir klasör kendi içine taşınamaz.");
        if (Path.GetDirectoryName(src) == destDir) continue;
        var name = Path.GetFileName(src);
        var target = Path.Combine(destDir, name);
        if (File.Exists(target) || Directory.Exists(target))
            return Err($"Hedefte “{name}” adında bir öğe zaten var.", 409);
        if (isDir) Directory.Move(src, target); else File.Move(src, target);
        shares.MovePrefix(uid, StorageService.Norm(p), StorageService.Join(destRel, name));
        moved++;
    }
    return Results.Ok(new { moved });
});

// ---------- paylaşım ----------
secured.MapPost("/share", (HttpContext c, StorageService st, ShareStore shares, ShareReq r) =>
{
    var uid = Uid(c);
    var full = st.Resolve(uid, r.Path);
    var rel = StorageService.Norm(r.Path);
    if (full == null || rel.Length == 0 || !(File.Exists(full) || Directory.Exists(full))) return Err("Öğe bulunamadı.", 404);
    return Results.Ok(new { token = shares.GetOrCreate(uid, rel) });
});

secured.MapPost("/unshare", (HttpContext c, ShareStore shares, ShareReq r) =>
{
    shares.Remove(Uid(c), StorageService.Norm(r.Path));
    return Results.Ok(new { ok = true });
});

app.MapGet("/s/{token}", (string token, string? dl, ShareStore shares, StorageService st) =>
{
    var s = shares.Find(token);
    if (s == null) return Results.Text("Bu bağlantı geçersiz veya kaldırılmış.", "text/plain; charset=utf-8", null, 404);
    var full = st.Resolve(s.UserId, s.Path);
    if (full == null) return Results.NotFound();
    if (Directory.Exists(full)) return ZipDir(full, Path.GetFileName(full));
    if (!File.Exists(full)) return Results.NotFound();
    var ct = StorageService.SafeContentType(full);
    var inline = dl != "1" && (ct.StartsWith("image/") || ct.StartsWith("video/") || ct.StartsWith("audio/") || ct == "application/pdf");
    return Results.File(full, ct, inline ? null : Path.GetFileName(full), enableRangeProcessing: true);
});

app.Run();
