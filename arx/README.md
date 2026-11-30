# Andijon Kvartira — server (API)

E��lonlarni saqlaydigan va hamma foydalanuvchilarga ko‘rsatadigan server.
Tashqi kutubxona yo‘q: faqat **Node.js 22.13 yoki yangiroq**. Ma’lumotlar SQLite bazasida, rasmlar diskda saqlanadi.

## Mahalliy ishga tushirish
```bash
cp .env.example .env        # ADMIN_KEY ni to‘ldiring
export $(grep -v '^#' .env | xargs)
npm start                   # http://localhost:3000
npm test                    # 9 ta test
```

## Internetga chiqarish (tavsiya)
Eng muhimi: **doimiy disk (volume)** kerak, aks holda e’lonlar har yangilanishda o‘chib ketadi.

1. **VPS (masalan Hetzner/DigitalOcean, ~5$/oy)** — eng ishonchli.
   `docker build -t ak . && docker run -d --restart=always -p 3000:3000 -v /srv/ak-data:/data -e ADMIN_KEY=... -e ALLOWED_ORIGINS=https://sizning-sayt.uz -e PUBLIC_URL=https://api.sizning-sayt.uz ak`
   Oldiga Caddy yoki Nginx qo‘yib HTTPS yoqing.
2. **Railway / Render / Fly.io** — Dockerfile’dan deploy qiling, `/data` ga Volume (Persistent Disk) ulang, o‘zgaruvchilarni `.env.example` bo‘yicha kiriting.

`/data` papkasidan muntazam zaxira nusxa oling (app.db + uploads).

## API
| Metod | Yo‘l | Tavsif |
|---|---|---|
| GET | `/api/listings` | Ro‘yxat. Filtr: `district, minPrice, maxPrice, rooms, q, sort(lo/hi/big), limit, offset`. Telefon ko‘rsatilmaydi |
| GET | `/api/listings/:id` | Batafsil (telefon bilan) |
| POST | `/api/listings` | E’lon yaratish. Javobda `manageToken` — egasi uni brauzerda saqlashi kerak |
| PATCH | `/api/listings/:id` | `X-Manage-Token` bilan: `rented, price, description, phone`. Admin: `featured, status` |
| DELETE | `/api/listings/:id` | `X-Manage-Token` yoki `X-Admin-Key` bilan |
| POST | `/api/reports` | Shikoyat: `{listingId, reason}` |
| GET | `/api/admin/reports` | Shikoyatlar ro‘yxati (`X-Admin-Key`) |
| GET | `/api/meta` | Hudud va tanlov ro‘yxatlari |

Rasmlar: JSON ichida `images: ["data:image/jpeg;base64,..."]` (4 tagacha, har biri ≤ 700 KB, JPEG/PNG/WEBP).

## Admin vazifalari (curl)
```bash
# Reklama belgisi (ro‘yxat tepasida chiqadi)
curl -X PATCH $API/api/listings/ID -H "X-Admin-Key: $KEY" -H "Content-Type: application/json" -d '{"featured":true}'
# Soxta e’lonni yashirish / o‘chirish
curl -X PATCH $API/api/listings/ID -H "X-Admin-Key: $KEY" -H "Content-Type: application/json" -d '{"status":"hidden"}'
curl -X DELETE $API/api/listings/ID -H "X-Admin-Key: $KEY"
```

## Xavfsizlik va cheklovlar
- Hisob (login) yo‘q: e’lon egasi `manageToken` orqali boshqaradi. Token yo‘qolsa (brauzer tozalansa) e’lonni faqat admin o‘chira oladi.
- Spamga qarshi: bir IP’dan soatiga 5 ta e’lon, 10 ta shikoyat, daqiqasiga 300 so‘rov.
- Telefon raqamlar ro‘yxatda yashirin, lekin batafsil sahifada ochiq (botlar yig‘ishi mumkin).
- Keyingi qadam: telefon raqamni SMS orqali tasdiqlash (Eskiz.uz) va foydalanuvchi hisoblari.
