# Depom

Kendi sunucunuzda çalışan, kişisel bulut depolama (drive) sitesi. Dosyalarınız üçüncü bir tarafın sunucusuna gitmez; evinizdeki diskte, gerçek klasörler olarak durur.

![.NET 8](https://img.shields.io/badge/.NET-8.0-512bd4)
![Bootstrap 5](https://img.shields.io/badge/Bootstrap-5.3-7952b3)
![Lisans: MIT](https://img.shields.io/badge/lisans-MIT-green)

<!-- Ekran görüntüsünü docs/ekran.png olarak ekleyip aşağıdaki satırın başındaki yorumu kaldırın -->
<!-- ![Depom ekran görüntüsü](docs/ekran.png) -->

## Özellikler

- **Hesap sistemi:** Kayıt ve giriş, şifreler PBKDF2 ile saklanır, hatalı girişlerde geçici kilit.
- **Dosya yönetimi:** Çoklu yükleme (sürükle-bırak, ilerleme çubuğu), klasör oluşturma, yeniden adlandırma, taşıma, silme, arama.
- **İndirme:** Dosyalar doğrudan, klasörler zip olarak iner. Büyük videolarda ileri sarma desteklenir.
- **Önizleme:** Resim, video, ses, PDF ve metin/kod dosyaları.
- **Paylaşım:** Herkese açık bağlantı oluşturma ve kaldırma.
- **Arayüz:** Telefon, tablet ve bilgisayarda uyumlu, ızgara/liste görünümü, açık/koyu tema.
- **Depolama kotası:** İsteğe bağlı kullanıcı başına sınır, disk doluluk göstergesi.
- **Veritabanı yok:** Dosyalar diskte, kullanıcı ve paylaşım bilgileri iki küçük JSON dosyasında tutulur.

## Gereksinimler

- [.NET 8 SDK](https://dotnet.microsoft.com/download)
- Windows, Linux veya macOS

## Hızlı başlangıç

```bash
git clone https://github.com/KULLANICI_ADINIZ/depom.git
cd depom
dotnet run
```

Tarayıcıda `http://localhost:5080` adresini açın ve kayıt olun. İlk kaydolan hesap sizin hesabınızdır.

> Hesabınızı oluşturduktan sonra `appsettings.json` içinde `"AllowRegistration": false` yapın; aksi halde siteyi görebilen herkes kayıt olabilir.

## Ayarlar

`appsettings.json`:

| Ayar | Açıklama | Varsayılan |
|---|---|---|
| `Storage:Root` | Dosyaların saklanacağı klasör (ör. `D:/Depom/files` veya `/mnt/depo/files`) | `data/files` |
| `Storage:DataRoot` | Kullanıcı ve paylaşım kayıtlarının klasörü | `data/meta` |
| `Storage:QuotaGB` | Kullanıcı başına kota, `0` sınırsız | `0` |
| `AllowRegistration` | Yeni kayıtlara izin ver | `true` |
| `Kestrel:Endpoints:Http:Url` | Dinlenecek adres ve port | `http://0.0.0.0:5080` |

Windows'ta yolları `\` yerine `/` ile yazın.

## Kendi diskinizi bağlama

- **Windows:** Diski NTFS biçimlendirin, `Storage:Root` değerini örneğin `D:/Depom/files` yapın.
- **Linux:** Diski `/etc/fstab` ile sabit bir yere bağlayın (ör. `/mnt/depo`), uygulamayı çalıştıran kullanıcıya yazma izni verin ve `Storage:Root` değerini `/mnt/depo/files` yapın.

Tek disk bozulursa veriler gider; önemli dosyalar için yedek alın.

## Yayına alma ve domain

```bash
dotnet publish -c Release -o publish
```

HTTPS olmadan yayına çıkmayın. En kolay yol [Caddy](https://caddyserver.com) kullanmaktır (sertifikayı kendisi alır ve yeniler):

```
drive.alanadiniz.com {
    reverse_proxy localhost:5080
}
```

Eve erişim için iki yol vardır:

1. **Port yönlendirme:** Modemden 80 ve 443 portlarını sunucuya yönlendirin. IP'niz değişiyorsa DDNS kullanın. Operatörünüz CGNAT uyguluyorsa bu yol çalışmaz.
2. **Cloudflare Tunnel:** Port açmak gerekmez, ancak ücretsiz planda tek istekte 100 MB üstü yükleme yapılamaz.

Linux için örnek systemd servisi (`/etc/systemd/system/depom.service`):

```ini
[Unit]
Description=Depom
After=network.target

[Service]
WorkingDirectory=/opt/depom
ExecStart=/usr/bin/dotnet /opt/depom/Depom.dll
Restart=always
User=depom
Environment=ASPNETCORE_ENVIRONMENT=Production

[Install]
WantedBy=multi-user.target
```

## Güvenlik notları

- Her kullanıcı yalnızca kendi klasörüne erişir; tüm yollar sunucuda doğrulanır (`..` ile dışarı çıkma engellenir).
- Oturum çerezi `HttpOnly` ve `SameSite=Strict` ayarlıdır.
- HTML ve SVG dosyaları önizlemede düz metin olarak sunulur, böylece yüklenen dosya sitede script çalıştıramaz.
- Paylaşım bağlantıları tahmin edilemez rastgele anahtarlar kullanır ama bağlantıya sahip herkes erişebilir.

## Proje yapısı

```
Program.cs        API uç noktaları ve ayarlar
Services.cs       Depolama, kullanıcı ve paylaşım servisleri
wwwroot/          Arayüz (HTML, CSS, JavaScript, Bootstrap)
  index.html      Ana uygulama
  login.html      Giriş ve kayıt
  js/app.js       Uygulama mantığı
```

## Yol haritası

- [ ] Çöp kutusu
- [ ] Klasör yükleme
- [ ] Seçili dosyaları tek zip olarak indirme
- [ ] Parçalı (chunked) yükleme
- [ ] Yönetici paneli

## Katkı

Hata bildirimi ve pull request'ler açıktır. Büyük değişikliklerden önce bir issue açıp konuşmanız iyi olur.

## Lisans

[MIT](LICENSE)
