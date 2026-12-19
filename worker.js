export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS headers for API
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    // Ensure D1 tables exist & seed initial products if empty
    await ensureSchema(env.DB);

    // SEO: robots.txt
    if (path === "/robots.txt") {
      return new Response(
        `User-agent: *\nAllow: /\nSitemap: ${url.origin}/sitemap.xml\n`,
        { headers: { "Content-Type": "text/plain; charset=utf-8" } }
      );
    }

    // SEO: sitemap.xml
    if (path === "/sitemap.xml") {
      const langs = ["ku", "ar", "en", "fa"];
      const urls = langs
        .map(
          (l) =>
            `<url><loc>${url.origin}/?lang=${l}</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`
        )
        .join("");
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`,
        { headers: { "Content-Type": "application/xml; charset=utf-8" } }
      );
    }

    // API: Get products (Public - NEVER expose supplier info)
    if (path === "/api/products" && request.method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id, title_ku, title_ar, title_en, title_fa, desc_ku, desc_ar, desc_en, desc_fa, category, price_usd, price_iqd, weight_kg, image_url, in_stock, created_at FROM ka_products WHERE in_stock = 1 ORDER BY id DESC"
      ).all();
      return Response.json({ ok: true, products: results }, { headers: corsHeaders });
    }

    // API: Get products with private supplier info (Admin)
    if (path === "/api/admin/products" && request.method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT * FROM ka_products ORDER BY id DESC"
      ).all();
      return Response.json({ ok: true, products: results }, { headers: corsHeaders });
    }

    // API: Batch-translate untranslated products (Admin)
    if (path === "/api/admin/translate-missing" && request.method === "POST") {
      const { results } = await env.DB.prepare(
        "SELECT id, title_fa FROM ka_products WHERE title_ar = title_fa OR title_ku = title_fa LIMIT 5"
      ).all();
      let updated = 0;
      for (const row of results) {
        try {
          const prompt = `Translate this product title into Kurdish Sorani (ku), Gulf Arabic (ar), and English (en). Return ONLY JSON: {"ku":"...","ar":"...","en":"..."}\nTitle: ${row.title_fa}`;
          const aiRes = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
            messages: [{ role: "user", content: prompt }],
            max_tokens: 250,
          });
          const m = (aiRes.response || "").match(/\{[\s\S]*\}/);
          if (m) {
            const tr = JSON.parse(m[0]);
            await env.DB.prepare(
              "UPDATE ka_products SET title_ku=?, title_ar=?, title_en=?, desc_ku=?, desc_ar=?, desc_en=? WHERE id=?"
            ).bind(
              tr.ku || row.title_fa, tr.ar || row.title_fa, tr.en || row.title_fa,
              tr.ku || row.title_fa, tr.ar || row.title_fa, tr.en || row.title_fa,
              row.id
            ).run();
            updated++;
          }
        } catch (_) {}
      }
      return Response.json({ ok: true, updated, remaining: results.length }, { headers: corsHeaders });
    }

    // API: Update product translations/image (Admin)
    if (path === "/api/admin/update-product" && request.method === "POST") {
      try {
        const body = await request.json();
        if (body.image_url) {
          await env.DB.prepare("UPDATE ka_products SET image_url = ? WHERE id = ?")
            .bind(body.image_url, Number(body.id)).run();
        }
        if (body.title_ku || body.title_ar || body.title_en) {
          await env.DB.prepare(
            "UPDATE ka_products SET title_ku=?, title_ar=?, title_en=?, desc_ku=?, desc_ar=?, desc_en=? WHERE id=?"
          ).bind(
            body.title_ku, body.title_ar, body.title_en,
            body.desc_ku || body.title_ku, body.desc_ar || body.title_ar, body.desc_en || body.title_en,
            Number(body.id)
          ).run();
        }
        return Response.json({ ok: true }, { headers: corsHeaders });
      } catch (err) {
        return Response.json({ ok: false, error: err.message }, { status: 400, headers: corsHeaders });
      }
    }

    // API: Add product (Admin)
    if (path === "/api/products" && request.method === "POST") {
      try {
        const body = await request.json();
        const {
          title_ku,
          title_ar,
          title_en,
          title_fa,
          desc_ku,
          desc_ar,
          desc_en,
          desc_fa,
          category,
          price_usd,
          weight_kg,
          image_url,
          supplier_name,
          supplier_phone,
          supplier_url,
        } = body;

        const priceUsdNum = Number(price_usd) || 0;
        const priceIqdNum = Math.round(priceUsdNum * 1310);

        const res = await env.DB.prepare(
          `INSERT INTO ka_products (title_ku, title_ar, title_en, title_fa, desc_ku, desc_ar, desc_en, desc_fa, category, price_usd, price_iqd, weight_kg, image_url, supplier_name, supplier_phone, supplier_url, in_stock)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        )
          .bind(
            title_ku || title_ar || title_fa || title_en,
            title_ar || title_fa || title_en,
            title_en || title_ar || title_fa,
            title_fa || title_ar || title_en,
            desc_ku || "",
            desc_ar || "",
            desc_en || "",
            desc_fa || "",
            category || "general",
            priceUsdNum,
            priceIqdNum,
            Number(weight_kg) || 1,
            image_url || "https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=800",
            supplier_name || "",
            supplier_phone || "",
            supplier_url || ""
          )
          .run();

        return Response.json({ ok: true, id: res.meta.last_row_id }, { headers: corsHeaders });
      } catch (err) {
        return Response.json({ ok: false, error: err.message }, { status: 400, headers: corsHeaders });
      }
    }

    // API: AI Auto-Translate Product to ku, ar, en, fa
    if (path === "/api/translate" && request.method === "POST") {
      try {
        const { title, desc } = await request.json();
        const prompt = `Translate the following e-commerce product title and description into 4 languages:
1. Kurdish Sorani (ku)
2. Gulf Arabic (ar)
3. English (en)
4. Persian (fa)

Return ONLY valid JSON with keys: title_ku, title_ar, title_en, title_fa, desc_ku, desc_ar, desc_en, desc_fa.
Input Title: ${title}
Input Description: ${desc}`;

        const aiRes = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
          messages: [{ role: "user", content: prompt }],
          max_tokens: 700,
        });

        const raw = aiRes.response || "";
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error("AI response was not valid JSON");
        const parsed = JSON.parse(jsonMatch[0]);
        return Response.json({ ok: true, data: parsed }, { headers: corsHeaders });
      } catch (err) {
        return Response.json({ ok: false, error: err.message }, { status: 500, headers: corsHeaders });
      }
    }

    // API: Create Order
    if (path === "/api/orders" && request.method === "POST") {
      try {
        const body = await request.json();
        const orderCode = "KA-" + Math.floor(100000 + Math.random() * 900000);
        await env.DB.prepare(
          `INSERT INTO ka_orders (order_code, product_id, product_title, qty, total_usd, customer_name, customer_phone, country, city, address, payment_method, tx_hash, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
        )
          .bind(
            orderCode,
            Number(body.product_id) || 0,
            body.product_title || "",
            Number(body.qty) || 1,
            Number(body.total_usd) || 0,
            body.customer_name || "",
            body.customer_phone || "",
            body.country || "",
            body.city || "",
            body.address || "",
            body.payment_method || "whatsapp",
            body.tx_hash || ""
          )
          .run();

        return Response.json({ ok: true, order_code: orderCode }, { headers: corsHeaders });
      } catch (err) {
        return Response.json({ ok: false, error: err.message }, { status: 400, headers: corsHeaders });
      }
    }

    // API: Get Visit & Store Stats (Admin)
    if (path === "/api/admin/stats" && request.method === "GET") {
      const today = new Date().toISOString().slice(0, 10);
      const todayRow = await env.DB.prepare("SELECT hits FROM ka_visits WHERE day = ?").bind(today).first();
      const totalRow = await env.DB.prepare("SELECT SUM(hits) as total FROM ka_visits").first();
      const prodRow = await env.DB.prepare("SELECT COUNT(*) as cnt FROM ka_products WHERE in_stock = 1").first();
      const ordRow = await env.DB.prepare("SELECT COUNT(*) as cnt FROM ka_orders").first();
      return Response.json({
        ok: true,
        today_visits: (todayRow && todayRow.hits) || 0,
        total_visits: (totalRow && totalRow.total) || 0,
        products_count: (prodRow && prodRow.cnt) || 0,
        orders_count: (ordRow && ordRow.cnt) || 0
      }, { headers: corsHeaders });
    }

    // API: List Orders (Admin - includes private supplier info)
    if (path === "/api/orders" && request.method === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT o.*, p.supplier_name, p.supplier_phone, p.supplier_url
         FROM ka_orders o
         LEFT JOIN ka_products p ON o.product_id = p.id
         ORDER BY o.id DESC LIMIT 100`
      ).all();
      return Response.json({ ok: true, orders: results }, { headers: corsHeaders });
    }

    // Record daily visit on storefront load
    if (path === "/" && request.method === "GET") {
      const today = new Date().toISOString().slice(0, 10);
      await env.DB.prepare(
        "INSERT INTO ka_visits (day, hits) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET hits = hits + 1"
      ).bind(today).run();
    }

    // Serve Main Storefront HTML
    const langParam = url.searchParams.get("lang");
    const defaultLang = ["ku", "ar", "en", "fa"].includes(langParam) ? langParam : "ar";
    return new Response(renderHTML(url.origin, defaultLang), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  },
};

async function ensureSchema(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS ka_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title_ku TEXT, title_ar TEXT, title_en TEXT, title_fa TEXT,
      desc_ku TEXT, desc_ar TEXT, desc_en TEXT, desc_fa TEXT,
      category TEXT DEFAULT 'general',
      price_usd REAL DEFAULT 0,
      price_iqd INTEGER DEFAULT 0,
      weight_kg REAL DEFAULT 1,
      image_url TEXT,
      in_stock INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS ka_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_code TEXT,
      product_id INTEGER,
      product_title TEXT,
      qty INTEGER DEFAULT 1,
      total_usd REAL DEFAULT 0,
      customer_name TEXT,
      customer_phone TEXT,
      country TEXT,
      city TEXT,
      address TEXT,
      payment_method TEXT,
      tx_hash TEXT,
      status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS ka_visits (
      day TEXT PRIMARY KEY,
      hits INTEGER DEFAULT 0
    )`),
  ]);

  // Safely add private supplier columns if table already existed
  for (const col of ["supplier_name TEXT", "supplier_phone TEXT", "supplier_url TEXT"]) {
    try {
      await db.prepare(`ALTER TABLE ka_products ADD COLUMN ${col}`).run();
    } catch (_) {}
  }

  const countRes = await db.prepare("SELECT COUNT(*) as cnt FROM ka_products").first();
  if (countRes && countRes.cnt === 0) {
    await db.batch([
      db.prepare(`INSERT INTO ka_products (title_ku, title_ar, title_en, title_fa, desc_ku, desc_ar, desc_en, desc_fa, category, price_usd, price_iqd, weight_kg, image_url)
        VALUES (
          'زەعفەرانی سوپەر نەگینی ئێرانی (١٠ گرام)',
          'زعفران سوبر نقين إيراني فاخر (10 جرام)',
          'Premium Iranian Super Negin Saffron (10g)',
          'زعفران سوپر نگین صادراتی (۱۰ گرم)',
          'زەعفەرانی ئەسڵی پلە یەک بە کوالێتی هەناردەکردن، گەیاندنی خێرا بۆ هەرێمی کوردستان و وڵاتانی عەرەبی.',
          'زعفران أصلي درجة أولى بجودة التصدير، شحن سريع لإقليم كردستان ودول الخليج.',
          'Authentic Grade-A export saffron with fast delivery to Kurdistan & Gulf countries.',
          'زعفران اصل درجه یک صادراتی با ارسال سریع به اقلیم کردستان و کشورهای عربی.',
          'food', 28, 36680, 0.2, 'https://images.unsplash.com/photo-1596040033229-a9821ebd058d?w=800'
        )`),
      db.prepare(`INSERT INTO ka_products (title_ku, title_ar, title_en, title_fa, desc_ku, desc_ar, desc_en, desc_fa, category, price_usd, price_iqd, weight_kg, image_url)
        VALUES (
          'فستقی ئەکبەری برژاوی ئێرانی (١ کیلۆگرام)',
          'فستق أكبري إيراني محمص فاخر (1 كجم)',
          'Roasted Iranian Akbari Pistachios (1kg)',
          'پسته اکبری دست‌چین صادراتی (۱ کیلوگرم)',
          'فستقی تازە و قەبارە گەورە بە تامی سروشتی، گونجاو بۆ دیاری و میوانی.',
          'فستق طازج حبة كبيرة محمص بعناية، مثالي للضيافة والهدايا.',
          'Fresh jumbo roasted Akbari pistachios, ideal for gifts and hospitality.',
          'پسته اکبری تازه و درشت صادراتی، مناسب برای هدیه و پذیرایی.',
          'food', 22, 28820, 1.1, 'https://images.unsplash.com/photo-1525904097878-94fb15835963?w=800'
        )`),
      db.prepare(`INSERT INTO ka_products (title_ku, title_ar, title_en, title_fa, desc_ku, desc_ar, desc_en, desc_fa, category, price_usd, price_iqd, weight_kg, image_url)
        VALUES (
          'فەرشی دەستچن یان ماشینی کاشان (٢x٣ مەتر)',
          'سجادة كاشان الفاخرة (2×3 متر)',
          'Luxury Kashan Persian Rug (2x3m)',
          'فرش لوکس کاشان صادراتی (۲×۳ متر)',
          'نەخشی ڕەسەنی ئێرانی بە ڕەنگی جێگیر و کوالێتی بەرز، ناردنی ڕاستەوخۆ لە ڕێگەی کارگۆی تەمەرچین.',
          'تصميم فارسي أصيل بألوان ثابتة وجودة عالية، شحن مباشر عبر منفذ تمرجين.',
          'Authentic Persian design with rich colors, direct cargo shipping via Tamarchin.',
          'طرح اصیل ایرانی با رنگ ثابت و کیفیت ممتاز، ارسال مستقیم از مرز تمرچین.',
          'home', 185, 242350, 14, 'https://images.unsplash.com/photo-1600166898405-da9535204843?w=800'
        )`),
      db.prepare(`INSERT INTO ka_products (title_ku, title_ar, title_en, title_fa, desc_ku, desc_ar, desc_en, desc_fa, category, price_usd, price_iqd, weight_kg, image_url)
        VALUES (
          'سێتی چا و قاوەی مسینی دەستکرد',
          'طقم شاي وقهوة نحاسي مشغول يدوياً',
          'Handcrafted Copper Tea & Coffee Set',
          'سرویس چای‌خوری و قهوه‌خوری مسی دست‌ساز',
          'دروستکراو بە دەست لە مسینی ڕەسەن، گونجاو بۆ دیاری تایبەت و ماڵەوە.',
          'صناعة يدوية من النحاس الأصلي الفاخر، مثالي للمجالس والهدايا.',
          'Hand-hammered pure copper set, perfect for majlis and luxury gifts.',
          'ساخته‌شده با دست از مس اصل، مناسب برای پذیرایی و هدیه لوکس.',
          'crafts', 65, 85150, 2.5, 'https://images.unsplash.com/photo-1576020799627-aeac74d58064?w=800'
        )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS ka_visits (
      day TEXT PRIMARY KEY,
      hits INTEGER DEFAULT 0
    )`),
  ]);
  }
}

function renderHTML(origin, defaultLang) {
  return `<!DOCTYPE html>
<html lang="${defaultLang}" dir="${defaultLang === "en" ? "ltr" : "rtl"}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Iran Erbil &amp; Gulf Market | متجر التصدير المباشر لإقليم كردستان والخليج</title>
  <meta name="description" content="متجر التصدير المباشر من إيران إلى أربيل والسليمانية ودول الخليج. زعفران، فستق، سجاد كاشان، عسل جبلي. شحن سريع عبر منفذ تمرجين | Iran Erbil &amp; Gulf Market." />
  <meta name="keywords" content="شراء زعفران إيراني أربيل, سجاد كاشان العراق, شحن من إيران إلى أربيل, کڕینی زەعفەران هەولێر, بازاڕی ئۆنلاینی کوردستان, Iranian saffron Erbil Dubai, Tamarchin cargo" />
  <meta property="og:title" content="Iran Erbil &amp; Gulf Market | متجر التصدير المباشر لكردستان والخليج" />
  <meta property="og:description" content="أفضل المنتجات الإيرانية الأصلية (زعفران، عسل، فستق، سجاد) مع شحن مباشر إلى أربيل، السليمانية، بغداد ودول الخليج." />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="${origin}/" />
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Store",
    "name": "Iran Erbil Direct",
    "url": "${origin}/",
    "telephone": "+989357958217",
    "areaServed": ["IQ", "AE", "SA", "KW", "QA", "OM", "BH"],
    "priceRange": "$$"
  }
  </script>
  <link rel="alternate" hreflang="ar" href="${origin}/?lang=ar" />
  <link rel="alternate" hreflang="ku" href="${origin}/?lang=ku" />
  <link rel="alternate" hreflang="en" href="${origin}/?lang=en" />
  <link rel="alternate" hreflang="fa" href="${origin}/?lang=fa" />
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&family=Plus+Jakarta+Sans:wght@500;700;800&family=Vazirmatn:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #ffffff;
      --surface: #f8fafc;
      --card: #ffffff;
      --border: #e2e8f0;
      --primary: #0e3a5c;
      --primary-hover: #164e63;
      --accent: #0f172a;
      --text: #0f172a;
      --muted: #475569;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Vazirmatn', 'Plus Jakarta Sans', 'Cairo', system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.75;
      font-size: 15.5px;
      letter-spacing: 0;
      -webkit-font-smoothing: antialiased;
    }
    .container { max-width: 1200px; margin: 0 auto; padding: 0 16px; }
    header {
      background: rgba(255, 255, 255, 0.95);
      backdrop-filter: blur(14px);
      border-bottom: 2px solid var(--primary);
      position: sticky;
      top: 0;
      z-index: 50;
    }
    .nav {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 0;
      gap: 12px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 1.25rem;
      font-weight: 800;
      color: var(--primary);
      letter-spacing: -0.01em;
    }
    .controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .lang-pills { display: flex; gap: 4px; background: var(--surface); padding: 4px; border-radius: 12px; border: 1px solid var(--border); }
    .lang-pill {
      background: transparent; border: none; color: var(--muted);
      padding: 5px 10px; border-radius: 8px; font-size: 0.82rem; font-weight: 700; cursor: pointer;
    }
    .lang-pill.active { background: var(--primary); color: #ffffff; }
    select, button, input, textarea {
      font-family: inherit;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      padding: 9px 14px;
      font-size: 0.92rem;
    }
    button { cursor: pointer; font-weight: 700; transition: all 0.2s ease; }
    .btn-primary { background: linear-gradient(135deg, #881337, #6b21a8); color: #fff; border: none; box-shadow: 0 4px 14px rgba(136,19,55,0.28); }
    .btn-primary:hover { transform: translateY(-1px); box-shadow: 0 6px 20px rgba(107,33,168,0.42); }
    .btn-accent { background: var(--accent); color: #ffffff; border: none; }
    .hero {
      padding: 48px 0 32px;
      text-align: center;
      background: radial-gradient(circle at top, rgba(136,19,55,0.08), rgba(107,33,168,0.04) 45%, transparent 70%);
    }
    .hero h1 { font-size: clamp(1.7rem, 3.6vw, 2.65rem); font-weight: 800; margin-bottom: 12px; color: #0f172a; letter-spacing: -0.02em; }
    .hero p { color: var(--muted); max-width: 680px; margin: 0 auto 20px; font-size: 1.02rem; }
    .badges { display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; }
    .badge {
      background: #0f172a;
      border: 1px solid #1e3a8a;
      padding: 7px 15px;
      border-radius: 999px;
      font-size: 0.84rem;
      color: #ffffff;
      font-weight: 700;
      box-shadow: 0 3px 10px rgba(15,23,42,0.18);
    }
    .filters {
      display: flex;
      gap: 10px;
      margin: 18px 0 22px;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(265px, 1fr));
      gap: 20px;
      padding-bottom: 70px;
    }
    select:focus, input:focus, textarea:focus {
      outline: none;
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(107,33,168,0.14);
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      box-shadow: 0 4px 16px rgba(15,23,42,0.04);
      transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.25s ease, box-shadow 0.25s ease;
    }
    .card:hover { transform: translateY(-5px); border-color: var(--accent); box-shadow: 0 16px 32px rgba(107,33,168,0.14); }
    .card img { transition: transform 0.35s ease; }
    .card:hover img { transform: scale(1.04); }
    .card img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; background: #f1f5f9; transition: transform 0.3s ease; }
    .card:hover img { transform: scale(1.03); }
    .card-body { padding: 16px; flex: 1; display: flex; flex-direction: column; gap: 8px; }
    .card-title { font-size: 1.02rem; font-weight: 800; line-height: 1.45; color: #0f172a; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.9em; }
    .card-desc { font-size: 0.84rem; color: var(--muted); flex: 1; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .price-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 8px; padding-top: 12px; border-top: 1px solid var(--border); }
    .price { font-size: 1.25rem; font-weight: 800; color: var(--primary); }
    .wa-float {
      position: fixed; bottom: 20px; left: 20px; z-index: 90;
      background: #25d366; color: #fff; padding: 12px 18px; border-radius: 999px;
      font-weight: 800; text-decoration: none; box-shadow: 0 6px 20px rgba(37,211,102,0.4);
      display: flex; align-items: center; gap: 8px; font-size: 0.92rem;
    }
    .wa-float:hover { transform: scale(1.05); }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(0,0,0,0.75);
      display: none; align-items: center; justify-content: center; z-index: 100; padding: 16px;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      background: var(--surface); border: 1px solid var(--border); border-radius: 16px;
      max-width: 520px; width: 100%; padding: 24px; max-height: 90vh; overflow-y: auto;
    }
    .modal h2 { margin-bottom: 14px; font-size: 1.25rem; }
    .form-group { margin-bottom: 12px; display: flex; flex-direction: column; gap: 4px; }
    .form-group label { font-size: 0.85rem; color: var(--muted); }
    .form-group input, .form-group select, .form-group textarea { width: 100%; }
    .usdt-box {
      background: #0f172a; border: 1px dashed var(--primary); padding: 10px;
      border-radius: 10px; font-size: 0.82rem; margin-top: 6px; word-break: break-all;
    }
    footer {
      border-top: 1px solid var(--border);
      padding: 24px 0;
      text-align: center;
      color: var(--muted);
      font-size: 0.85rem;
    }
  </style>
</head>
<body>
  <header>
    <div class="container nav">
      <div class="brand" style="color:#0e3a5c;">🌍 <span id="brand-name">Iran Erbil & Gulf Market</span></div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <a href="https://wa.me/989357958217" target="_blank" style="display:inline-flex;align-items:center;gap:6px;background:linear-gradient(135deg,#16a34a,#15803d);color:#fff;padding:7px 15px;border-radius:999px;font-weight:800;font-size:0.86rem;text-decoration:none;box-shadow:0 3px 10px rgba(22,163,74,0.28);" dir="ltr">📲 WhatsApp: +98 935 795 8217</a>
        <span id="header-visit-stats" style="display:inline-flex;align-items:center;gap:6px;background:#0e3a5c;border:1px solid #164e63;color:#ffffff;padding:7px 14px;border-radius:999px;font-weight:700;font-size:0.82rem;box-shadow:0 2px 8px rgba(14,58,92,0.18);">📊 ...</span>
      </div>
      <div class="controls">
        <div class="lang-pills">
          <button type="button" class="lang-pill" data-lang="ar" onclick="setLang('ar')">العربية</button>
          <button type="button" class="lang-pill" data-lang="ku" onclick="setLang('ku')">کوردی</button>
          <button type="button" class="lang-pill" data-lang="en" onclick="setLang('en')">EN</button>
          <button type="button" class="lang-pill" data-lang="fa" onclick="setLang('fa')">فارسی</button>
        </div>
        <button class="btn-accent" onclick="openAdminModal()" id="btn-admin">⚙️ Admin</button>
      </div>
    </div>
  </header>

  <section class="hero">
    <div class="container">
      <h1 id="hero-title"></h1>
      <p id="hero-sub"></p>
      <div class="badges">
        <span class="badge" id="badge-1"></span>
        <span class="badge" id="badge-2"></span>
        <span class="badge" id="badge-3"></span>
      </div>
    </div>
  </section>

  <main class="container">
    <div class="filters">
      <input type="text" id="search-input" oninput="renderProducts()" style="min-width:240px; flex:1;" />
      <select id="cat-select" onchange="renderProducts()">
        <option value="all" id="cat-all"></option>
        <option value="food" id="cat-food"></option>
        <option value="home" id="cat-home"></option>
        <option value="crafts" id="cat-crafts"></option>
        <option value="general" id="cat-general"></option>
      </select>
    </div>
    <div class="grid" id="products-grid"></div>
    <div id="pagination-bar" style="display:flex; justify-content:center; gap:8px; flex-wrap:wrap; padding-bottom:50px;"></div>
  </main>

  <!-- Checkout Modal -->
  <div class="modal-backdrop" id="order-modal">
    <div class="modal">
      <h2 id="modal-order-title"></h2>
      <p id="order-product-label" style="color:var(--primary); font-weight:700; margin-bottom:12px;"></p>
      <form onsubmit="submitOrder(event)">
        <div class="form-group">
          <label id="lbl-name"></label>
          <input type="text" id="ord-name" required />
        </div>
        <div class="form-group">
          <label id="lbl-phone"></label>
          <input type="text" id="ord-phone" placeholder="+964 750 ..." required />
        </div>
        <div class="form-group">
          <label id="lbl-country"></label>
          <select id="ord-country" onchange="updateShippingNote()">
            <option value="Kurdistan (Erbil/Sulaymaniyah/Duhok)">هەرێمی کوردستان / إقليم كردستان (أربيل، السليمانية، دهوك)</option>
            <option value="Iraq (Baghdad/Basra)">العراق (بغداد، البصرة، كركوك، النجف)</option>
            <option value="UAE / Dubai">الإمارات / دبي</option>
            <option value="Saudi Arabia">المملكة العربية السعودية</option>
            <option value="Kuwait / Qatar / Oman / Bahrain">الكويت / قطر / عمان / البحرين</option>
            <option value="Worldwide (EU / Russia / Global)">🌍 کل جهان / جميع أنحاء العالم / Worldwide (EU, Russia, Global)</option>
          </select>
        </div>
        <div class="form-group">
          <label id="lbl-city"></label>
          <input type="text" id="ord-city" required />
        </div>
        <div class="form-group">
          <label id="lbl-qty"></label>
          <input type="number" id="ord-qty" value="1" min="1" onchange="updateOrderTotal()" />
        </div>
        <div class="form-group">
          <label id="lbl-pay"></label>
          <select id="ord-pay" onchange="toggleUsdtBox()">
            <option value="whatsapp" id="pay-wa"></option>
            <option value="usdt_trc20" id="pay-usdt"></option>
            <option value="hawala" id="pay-hawala"></option>
          </select>
          <div class="usdt-box" id="usdt-box" style="display:none;">
            <strong>USDT (TRC20):</strong> <span id="usdt-addr">TZ565aUJX6hhFjmLekK7JZzv2S3wpgFVTZ</span>
            <input type="text" id="ord-tx" placeholder="TxID / Hash" style="margin-top:6px;" />
          </div>
        </div>
        <p id="order-total-text" style="font-weight:800; color:var(--accent); margin:10px 0;"></p>
        <div style="display:flex; gap:10px;">
          <button type="submit" class="btn-primary" style="flex:1;" id="btn-confirm-order"></button>
          <button type="button" onclick="closeModal('order-modal')" id="btn-close-order"></button>
        </div>
      </form>
    </div>
  </div>

  <!-- Admin Modal -->
  <div class="modal-backdrop" id="admin-modal">
    <div class="modal">
      <h2>⚙️ Add Product (Auto-Translate 4 Languages)</h2>
      <div class="form-group">
        <label>Title (any language, e.g. Persian/Arabic/English)</label>
        <input type="text" id="adm-title" placeholder="مثلاً: عسل طبیعی کوهستان پیرانشهر" />
      </div>
      <div class="form-group">
        <label>Description</label>
        <textarea id="adm-desc" rows="2" placeholder="توضیح کوتاه محصول..."></textarea>
      </div>
      <button type="button" class="btn-accent" onclick="aiTranslateProduct()" style="width:100%; margin-bottom:12px;">✨ AI Translate to ku / ar / en / fa</button>
      <div class="form-group"><label>Kurdish (ku)</label><input type="text" id="adm-ku" /></div>
      <div class="form-group"><label>Arabic (ar)</label><input type="text" id="adm-ar" /></div>
      <div class="form-group"><label>English (en)</label><input type="text" id="adm-en" /></div>
      <div class="form-group"><label>Persian (fa)</label><input type="text" id="adm-fa" /></div>
      <div class="form-group"><label>Price (USD $)</label><input type="number" id="adm-price" value="25" /></div>
      <div class="form-group"><label>Image URL</label><input type="text" id="adm-img" placeholder="https://..." /></div>
      <hr style="border-color:var(--border); margin:12px 0;" />
      <p style="font-size:0.82rem; color:var(--accent); margin-bottom:8px;">🔒 Private Supplier Info (Hidden from Customers)</p>
      <div class="form-group"><label>Supplier / Store Name</label><input type="text" id="adm-sup-name" placeholder="مثلاً: فروشگاه زعفران قائنات" /></div>
      <div class="form-group"><label>Supplier WhatsApp / Phone</label><input type="text" id="adm-sup-phone" placeholder="0915..." /></div>
      <div class="form-group"><label>Supplier Link</label><input type="text" id="adm-sup-url" placeholder="https://basalam.com/..." /></div>
      <div style="display:flex; gap:10px; margin-bottom:12px;">
        <button type="button" class="btn-primary" style="flex:1;" onclick="saveNewProduct()">Save Product</button>
        <button type="button" class="btn-accent" onclick="loadAdminOrders()">📦 Orders & Suppliers</button>
        <button type="button" onclick="closeModal('admin-modal')">Close</button>
      </div>
      <div id="admin-orders-list" style="font-size:0.82rem; max-height:200px; overflow-y:auto;"></div>
    </div>
  </div>

  <a href="https://wa.me/989357958217" target="_blank" class="wa-float">💬 WhatsApp</a>

  <footer>
    <div class="container">
      <p>Iran Erbil Direct Export &copy; 2026 | WhatsApp: +98 935 795 8217 | Tamarchin Border Cargo</p>
      <p id="public-visit-stats" style="margin-top:6px; font-weight:700; color:var(--primary);"></p>
    </div>
  </footer>

  <script>
    const WHATSAPP_NUMBER = "989357958217";
    const I18N = {
      ar: {
        brand: "كورد عرب دايركت",
        heroTitle: "تسوق مباشرة من إيران إلى كردستان ودول الخليج",
        heroSub: "أفضل المنتجات الإيرانية الأصلية بأسعار الجملة، شحن سريع ومضمون عبر منفذ تمرجين والشحن الجوي.",
        b1: "🚚 شحن سريع لكردستان والعراق",
        b2: "💳 الدفع بالواتساب / USDT / حوالة",
        b3: "💎 جودة تصدير أصلية 100%",
        search: "ابحث عن منتج...",
        catAll: "جميع الأقسام", catFood: "زعفران ومكسرات", catHome: "سجاد ومنزل", catCrafts: "تحف ونحاسيات", catGeneral: "عام",
        buyBtn: "🛒 اطلب الآن",
        orderTitle: "إتمام الطلب والشحن المباشر",
        lblName: "الاسم الكامل", lblPhone: "رقم الواتساب", lblCountry: "الدولة / الإقليم",
        lblCity: "المدينة والعنوان", lblQty: "الكمية", lblPay: "طريقة الدفع",
        payWa: "تأكيد عبر الواتساب (دفع عند الاستلام / تنسيق)",
        payUsdt: "عملة رقمية USDT (TRC20)",
        payHawala: "حوالة صرافة",
        confirmBtn: "تأكيد وإرسال الطلب للواتساب",
        closeBtn: "إغلاق",
        totalLbl: "المجموع مع الشحن:",
        shipNote: "🚚 السعر + الشحن المباشر"
      },
      ku: {
        brand: "مارکێتی ئێران هەولێر و کەنداو",
        heroTitle: "کڕینی ڕاستەوخۆ لە ئێرانەوە بۆ هەرێمی کوردستان و وڵاتانی عەرەبی",
        heroSub: "باشترین بەرهەمە ئەسڵییەکانی ئێران بە نرخی گونجاو، ناردنی خێرا و دڵنیا لە ڕێگەی مەرزی تەمەرچین.",
        b1: "🚚 گەیاندنی خێرا بۆ هەرێمی کوردستان",
        b2: "💳 پارەدان بە واتساپ / USDT / حەواڵە",
        b3: "💎 کوالێتی هەناردەکردن ١٠٠٪ ئەسڵی",
        search: "گەڕان بۆ بەرهەم...",
        catAll: "هەموو بەشەکان", catFood: "زەعفەران و چەرەسات", catHome: "فەرش و ماڵ", catCrafts: "دەستکرد و مس", catGeneral: "گشتی",
        buyBtn: "🛒 داواکردن",
        orderTitle: "تەواوکردنی داواکاری و ناردن",
        lblName: "ناوی تەواو", lblPhone: "ژمارەی واتساپ", lblCountry: "وڵات / هەرێم",
        lblCity: "شار و ناونیشان", lblQty: "بڕ (عدد)", lblPay: "شێوازی پارەدان",
        payWa: "دڵنیاکردنەوە لە ڕێگەی واتساپ",
        payUsdt: "دراوی دیجیتاڵی USDT (TRC20)",
        payHawala: "حەواڵەی سەرافە",
        confirmBtn: "ناردنی داواکاری بۆ واتساپ",
        closeBtn: "داخستن",
        totalLbl: "کۆی گشتی لەگەڵ گەیاندن:",
        shipNote: "🚚 نرخ + تێچووی گەیاندن"
      },
      en: {
        brand: "Iran Erbil & Gulf Market",
        heroTitle: "Direct Export Store to Kurdistan & Arab Gulf",
        heroSub: "Authentic Iranian products at direct prices with fast cargo shipping via Tamarchin border & air freight.",
        b1: "🚚 Fast Delivery to Kurdistan & Iraq",
        b2: "💳 WhatsApp / USDT / Hawala",
        b3: "💎 100% Authentic Export Quality",
        search: "Search products...",
        catAll: "All Categories", catFood: "Saffron & Nuts", catHome: "Rugs & Home", catCrafts: "Handicrafts", catGeneral: "General",
        buyBtn: "🛒 Order Now",
        orderTitle: "Direct Order & Shipping",
        lblName: "Full Name", lblPhone: "WhatsApp Number", lblCountry: "Country / Region",
        lblCity: "City & Address", lblQty: "Quantity", lblPay: "Payment Method",
        payWa: "WhatsApp Confirmation (Cash / Coordination)",
        payUsdt: "Crypto USDT (TRC20)",
        payHawala: "Exchange Hawala",
        confirmBtn: "Confirm & Send to WhatsApp",
        closeBtn: "Close",
        totalLbl: "Total with Shipping:",
        shipNote: "🚚 Price + Direct Shipping"
      },
      fa: {
        brand: "ایران اربیل و خلیج مارکت",
        heroTitle: "فروشگاه صادرات مستقیم به اقلیم کردستان و کشورهای عربی",
        heroSub: "فروش مستقیم محصولات اصل ایرانی با قیمت رقابتی و ارسال سریع از مرز تمرچین و کارگو هوایی.",
        b1: "🚚 ارسال سریع به اربیل، سلیمانیه و خلیج",
        b2: "💳 پرداخت واتساپ / تتر USDT / صرافی",
        b3: "💎 تضمین اصالت صادراتی ۱۰۰٪",
        search: "جستجوی محصول...",
        catAll: "همه دسته‌ها", catFood: "زعفران و خشکبار", catHome: "فرش و خانه", catCrafts: "صنایع دستی", catGeneral: "عمومی",
        buyBtn: "🛒 ثبت سفارش",
        orderTitle: "ثبت سفارش و ارسال مستقیم",
        lblName: "نام و نام خانوادگی", lblPhone: "شماره واتساپ", lblCountry: "کشور / اقلیم",
        lblCity: "شهر و آدرس", lblQty: "تعداد", lblPay: "روش پرداخت",
        payWa: "تایید از طریق واتساپ (هماهنگی / پرداخت در محل)",
        payUsdt: "ارز دیجیتال USDT (TRC20)",
        payHawala: "حواله صرافی",
        confirmBtn: "ثبت و ارسال به واتساپ",
        closeBtn: "بستن",
        totalLbl: "جمع کل با حمل‌ونقل:",
        shipNote: "🚚 قیمت + هزینه حمل‌ونقل"
      }
    };

    let currentLang = localStorage.getItem("ka_lang") || "${defaultLang}";
    let products = [];
    let selectedProduct = null;
    let currentPage = 1;
    const PER_PAGE = 50;
    const MAX_PAGES = 100;

    function setLang(lang) {
      currentLang = lang;
      localStorage.setItem("ka_lang", lang);
      document.documentElement.lang = lang;
      document.documentElement.dir = lang === "en" ? "ltr" : "rtl";
      document.querySelectorAll(".lang-pill").forEach(b => b.classList.toggle("active", b.dataset.lang === lang));
      const t = I18N[lang];
      document.getElementById("brand-name").textContent = t.brand;
      document.getElementById("hero-title").textContent = t.heroTitle;
      document.getElementById("hero-sub").textContent = t.heroSub;
      document.getElementById("badge-1").textContent = t.b1;
      document.getElementById("badge-2").textContent = t.b2;
      document.getElementById("badge-3").textContent = t.b3;
      document.getElementById("search-input").placeholder = t.search;
      document.getElementById("cat-all").textContent = t.catAll;
      document.getElementById("cat-food").textContent = t.catFood;
      document.getElementById("cat-home").textContent = t.catHome;
      document.getElementById("cat-crafts").textContent = t.catCrafts;
      document.getElementById("cat-general").textContent = t.catGeneral;
      document.getElementById("modal-order-title").textContent = t.orderTitle;
      document.getElementById("lbl-name").textContent = t.lblName;
      document.getElementById("lbl-phone").textContent = t.lblPhone;
      document.getElementById("lbl-country").textContent = t.lblCountry;
      document.getElementById("lbl-city").textContent = t.lblCity;
      document.getElementById("lbl-qty").textContent = t.lblQty;
      document.getElementById("lbl-pay").textContent = t.lblPay;
      document.getElementById("pay-wa").textContent = t.payWa;
      document.getElementById("pay-usdt").textContent = t.payUsdt;
      document.getElementById("pay-hawala").textContent = t.payHawala;
      document.getElementById("btn-confirm-order").textContent = t.confirmBtn;
      document.getElementById("btn-close-order").textContent = t.closeBtn;
      renderProducts();
    }

    async function loadProducts() {
      const res = await fetch("/api/products");
      const data = await res.json();
      if (data.ok) {
        products = data.products;
        renderProducts();
      }
    }

    function renderProducts() {
      const q = (document.getElementById("search-input").value || "").toLowerCase();
      const cat = document.getElementById("cat-select").value;
      const t = I18N[currentLang];
      const grid = document.getElementById("products-grid");

      const filtered = products.filter(p => {
        if (cat !== "all" && p.category !== cat) return false;
        const title = (p["title_" + currentLang] || p.title_ar || "").toLowerCase();
        const desc = (p["desc_" + currentLang] || p.desc_ar || "").toLowerCase();
        return title.includes(q) || desc.includes(q);
      });

      const totalPages = Math.min(MAX_PAGES, Math.max(1, Math.ceil(filtered.length / PER_PAGE)));
      if (currentPage > totalPages) currentPage = totalPages;
      const startIdx = (currentPage - 1) * PER_PAGE;
      const pageItems = filtered.slice(startIdx, startIdx + PER_PAGE);

      grid.innerHTML = pageItems.map(p => {
        const title = p["title_" + currentLang] || p.title_ar || p.title_en;
        const desc = p["desc_" + currentLang] || p.desc_ar || p.desc_en;
        const priceStr = "$" + Number(p.price_usd).toFixed(2);
        return \`
          <div class="card">
            <img src="\${p.image_url}" alt="\${title}" loading="lazy" />
            <div class="card-body">
              <div class="card-title">\${title}</div>
              <div class="card-desc">\${desc}</div>
              <div class="price-row">
                <div>
                  <span class="price">\${priceStr}</span>
                  <div style="font-size:0.75rem; color:var(--muted);">\${t.shipNote}</div>
                </div>
                <button class="btn-primary" onclick="openOrderModal(\${p.id})">\${t.buyBtn}</button>
              </div>
            </div>
          </div>
        \`;
      }).join("");

      const pagBar = document.getElementById("pagination-bar");
      if (pagBar) {
        let btns = "";
        for (let i = 1; i <= totalPages; i++) {
          const activeStyle = i === currentPage ? "background:var(--primary);color:#fff;border-color:var(--primary);" : "";
          btns += \`<button type="button" style="\${activeStyle}" onclick="currentPage=\${i};renderProducts();window.scrollTo({top:0,behavior:'smooth'});">\${i}</button>\`;
        }
        pagBar.innerHTML = btns;
      }
    }

    function openOrderModal(id) {
      selectedProduct = products.find(p => p.id === id);
      if (!selectedProduct) return;
      const title = selectedProduct["title_" + currentLang] || selectedProduct.title_ar;
      document.getElementById("order-product-label").textContent = title;
      document.getElementById("ord-qty").value = 1;
      updateOrderTotal();
      document.getElementById("order-modal").classList.add("open");
    }

    function getShippingRate(country) {
      if (country.startsWith("Kurdistan")) return { base: 7, perKg: 4 };
      if (country.startsWith("Iraq")) return { base: 10, perKg: 5.5 };
      if (country.startsWith("Worldwide")) return { base: 28, perKg: 12 };
      return { base: 22, perKg: 7.5 };
    }

    function updateShippingNote() {
      updateOrderTotal();
    }

    function updateOrderTotal() {
      if (!selectedProduct) return;
      const qty = Number(document.getElementById("ord-qty").value) || 1;
      const country = document.getElementById("ord-country").value;
      const rate = getShippingRate(country);
      const weight = (Number(selectedProduct.weight_kg) || 1) * qty;
      const shippingUsd = rate.base + (weight * rate.perKg);
      const subtotalUsd = qty * Number(selectedProduct.price_usd);
      const totalUsd = subtotalUsd + shippingUsd;
      document.getElementById("order-total-text").textContent =
        I18N[currentLang].totalLbl + " $" + totalUsd.toFixed(2) + " (Shipping: $" + shippingUsd.toFixed(2) + ")";
    }

    function toggleUsdtBox() {
      const m = document.getElementById("ord-pay").value;
      document.getElementById("usdt-box").style.display = m === "usdt_trc20" ? "block" : "none";
    }

    function closeModal(id) {
      document.getElementById(id).classList.remove("open");
    }

    async function submitOrder(e) {
      e.preventDefault();
      if (!selectedProduct) return;
      const qty = Number(document.getElementById("ord-qty").value) || 1;
      const country = document.getElementById("ord-country").value;
      const rate = getShippingRate(country);
      const weight = (Number(selectedProduct.weight_kg) || 1) * qty;
      const shippingUsd = rate.base + (weight * rate.perKg);
      const totalUsd = (qty * Number(selectedProduct.price_usd)) + shippingUsd;
      const payload = {
        product_id: selectedProduct.id,
        product_title: selectedProduct["title_" + currentLang] || selectedProduct.title_ar,
        qty,
        total_usd: totalUsd,
        customer_name: document.getElementById("ord-name").value,
        customer_phone: document.getElementById("ord-phone").value,
        country: document.getElementById("ord-country").value,
        city: document.getElementById("ord-city").value,
        payment_method: document.getElementById("ord-pay").value,
        tx_hash: document.getElementById("ord-tx").value
      };

      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      const orderCode = data.order_code || "KA-NEW";
      const msg = \`🛒 New Order (\${orderCode})\\nProduct: \${payload.product_title}\\nQty: \${qty} | Total: $\${totalUsd}\\nName: \${payload.customer_name}\\nPhone: \${payload.customer_phone}\\nDestination: \${payload.country} - \${payload.city}\\nPayment: \${payload.payment_method}\`;
      window.open("https://wa.me/" + WHATSAPP_NUMBER + "?text=" + encodeURIComponent(msg), "_blank");
      closeModal("order-modal");
    }

    function openAdminModal() {
      document.getElementById("admin-modal").classList.add("open");
      fetch("/api/admin/stats").then(r => r.json()).then(s => {
        if (s.ok) {
          document.getElementById("admin-orders-list").innerHTML =
            \`<div style="background:#fef2f2;border:1px solid #fecaca;padding:10px;border-radius:10px;margin-bottom:10px;color:#991b1b;font-weight:700;">
              📊 بازدید امروز: \${s.today_visits} | کل بازدید: \${s.total_visits} | محصولات: \${s.products_count} | سفارش‌ها: \${s.orders_count}
            </div>\`;
        }
      });
    }

    async function aiTranslateProduct() {
      const title = document.getElementById("adm-title").value;
      const desc = document.getElementById("adm-desc").value;
      if (!title) return alert("Enter a title first");
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, desc })
      });
      const data = await res.json();
      if (data.ok && data.data) {
        document.getElementById("adm-ku").value = data.data.title_ku || "";
        document.getElementById("adm-ar").value = data.data.title_ar || "";
        document.getElementById("adm-en").value = data.data.title_en || "";
        document.getElementById("adm-fa").value = data.data.title_fa || "";
      } else {
        alert("Translate error: " + (data.error || "unknown"));
      }
    }

    async function saveNewProduct() {
      const payload = {
        title_ku: document.getElementById("adm-ku").value,
        title_ar: document.getElementById("adm-ar").value,
        title_en: document.getElementById("adm-en").value,
        title_fa: document.getElementById("adm-fa").value,
        desc_ku: document.getElementById("adm-desc").value,
        desc_ar: document.getElementById("adm-desc").value,
        desc_en: document.getElementById("adm-desc").value,
        desc_fa: document.getElementById("adm-desc").value,
        price_usd: document.getElementById("adm-price").value,
        image_url: document.getElementById("adm-img").value,
        supplier_name: document.getElementById("adm-sup-name").value,
        supplier_phone: document.getElementById("adm-sup-phone").value,
        supplier_url: document.getElementById("adm-sup-url").value
      };
      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.ok) {
        closeModal("admin-modal");
        loadProducts();
      } else {
        alert("Error: " + data.error);
      }
    }

    async function loadAdminOrders() {
      const box = document.getElementById("admin-orders-list");
      box.innerHTML = "Loading...";
      const res = await fetch("/api/orders");
      const data = await res.json();
      if (!data.ok || !data.orders.length) {
        box.innerHTML = "<p>No orders yet.</p>";
        return;
      }
      box.innerHTML = data.orders.map(o => \`
        <div style="border:1px solid var(--border); padding:8px; border-radius:8px; margin-bottom:6px; background:#0f172a;">
          <strong>\${o.order_code}</strong> | \${o.product_title} (x\${o.qty}) - <b>$\${o.total_usd}</b><br/>
          👤 \${o.customer_name} (\${o.customer_phone}) — \${o.country}, \${o.city}<br/>
          🔒 <span style="color:var(--accent);">Supplier: \${o.supplier_name || "N/A"} | 📞 \${o.supplier_phone || "N/A"}</span>
        </div>
      \`).join("");
    }

    setLang(currentLang);
    loadProducts();
    fetch("/api/admin/stats").then(r => r.json()).then(s => {
      if (s.ok) {
        const el = document.getElementById("public-visit-stats");
        if (el) el.textContent = \`📊 Today: \${s.today_visits} | Total Visits: \${s.total_visits} | Products: \${s.products_count}\`;
        const hEl = document.getElementById("header-visit-stats");
        if (hEl) hEl.textContent = \`📊 Today: \${s.today_visits} | Total: \${s.total_visits}\`;
      }
    });
  </script>
</body>
</html>`;
}
