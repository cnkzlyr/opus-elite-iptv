# Opus Elite IPTV Player (Android)

Modern, hızlı ve akıllı **Android IPTV Player** (YouTube / Netflix / Opus tarzı dokunmatik oynatıcı deneyimi, çoklu playlist birleştirme, canlı kayıt, timeshift ve PiP desteği).

## Özellikler

- **YouTube / Netflix Tarzı Oynatıcı Kontrolleri:**
  - **Dikey Mod:** Üstte 16:9 oynatıcı, altta kanal bilgisi, tek dokunuşla kalite/kaynak değiştirme, kayıt, PiP ve sıradaki kanallar listesi.
  - **Yatay Tam Ekran:** Çift dokunma ile `-10s / +10s` sarma, sol dikey kaydırma ile gerçek ekran parlaklığı, sağ dikey kaydırma ile gerçek sistem sesi, yatay kaydırma ile süre atlama.
- **Akıllı Kalite Seçimi ve Otomatik Failover:**
  - Aynı kanalın tüm kalitelerini (`RAW 50FPS`, `4K UHD`, `FHD`, `HEVC`, `HD`) tek kartta gruplar, en yüksek kaliteden başlayarak açar.
  - Yanıt vermeyen veya bozuk yayınları otomatik işaretler ve kesintisiz olarak sıradaki çalışan yedek kaynağa / kanala geçer.
  - Kaynak sağlığı / gecikme testi (`probeStream`).
- **Gelişmiş Sıralama & Filtreleme:**
  - **Kanal Grupları:** Özel sıralama (`▲ / ▼`), başa sabitleme (`📌`), `A-Z`, `Z-A`, `Kanal Sayısı`, grup arama ve toplu gizleme (`Sadece TR:`, `+18 Gizle`).
  - **Kanallar:** `A-Z`, `Z-A`, `En Yüksek Kalite`, `Sağlam Linkler Önce`, kalite filtresi (`4K`, `RAW`, `HD`) ve bozuk kanalları gizleme.
  - **Çoklu Playlist:** Birden fazla Xtream Codes & M3U listesini öncelik sırasına göre sıralama ve tek havuzda birleştirme.
- **Canlı Yayın Kaydetme & Timeshift:**
  - Doğrudan arka plan TS akış kaydedici ile canlı yayını `/sdcard/Download/IPTV_Recordings/` klasörüne kaydetme ve uygulama içinden oynatma.
  - Canlı yayında geri sarma ve tek dokunuşla **"Canlıya Dön"** senkronizasyonu.
- **Picture-in-Picture (PiP) & Panodan Otomatik Link Algılama:**
  - Android PiP penceresi desteği ve panoya kopyalanan M3U / Xtream linklerini otomatik algılama.

## Kurulum

En güncel APK dosyasını **Releases** bölümünden indirip Android cihazınıza kurabilirsiniz veya Termux üzerinde `apk-builder` ile derleyebilirsiniz:

```bash
apk-builder build xtream_player
```
