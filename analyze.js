export default async function handler(req, res) {
  // CORS headers
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method === "GET") {
    return res.status(200).json({
      status: "ok",
      message: "All Discount /api/analyze is live. Send POST { queryOrUrl }."
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const queryOrUrl = (body.queryOrUrl || body.query || body.url || "").trim();

    if (!queryOrUrl) {
      return res.status(400).json({ error: "Missing queryOrUrl" });
    }

    const MARGIN_FLOOR = 249;
    const FALLBACK_AFFILIATE = "https://fktr.in/cmonB3s";

    // Helper: extract clean title from Flipkart / Amazon / Meesho URL
    function cleanTitleFromInput(input) {
      const raw = input.trim();
      if (/^https?:\/\//i.test(raw) || /flipkart|amazon|meesho/i.test(raw)) {
        try {
          const u = new URL(raw.startsWith("http") ? raw : "https://" + raw);
          const segs = u.pathname.split("/").filter(Boolean);
          let best = "";
          for (const s of segs) {
            if (/^(dl|p|dp|gp|product|item|ref|s|buy)$/i.test(s)) continue;
            if (/^itm[a-z0-9]+$/i.test(s)) continue;
            if (/^[A-Z0-9]{10}$/.test(s)) continue;
            if (s.includes("-") && s.length > best.length) best = s;
          }
          if (best) {
            return best
              .replace(/[-_]+/g, " ")
              .replace(/\s+/g, " ")
              .trim()
              .replace(/\b\w/g, (c) => c.toUpperCase());
          }
        } catch (_) {}
      }
      return raw;
    }

    const fallbackTitle = cleanTitleFromInput(queryOrUrl);
    const apiKey = process.env.GEMINI_API_KEY;

    // 1. Try extracting real OG image if it's a URL (best-effort, fast timeout)
    let scrapedImages = [];
    if (/^https?:\/\//i.test(queryOrUrl)) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3500);
        const pageRes = await fetch(queryOrUrl, {
          signal: controller.signal,
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html"
          }
        });
        clearTimeout(timeout);
        if (pageRes.ok) {
          const html = await pageRes.text();
          const ogMatches = [...html.matchAll(/property=["']og:image["'][^>]*content=["']([^"']+)["']/gi)];
          for (const m of ogMatches) {
            if (m[1] && !scrapedImages.includes(m[1])) scrapedImages.push(m[1]);
          }
        }
      } catch (_) {}
    }

    // 2. Call Gemini API if GEMINI_API_KEY is configured
    if (apiKey) {
      const prompt = `You are an Indian e-commerce product analyzer for "All Discount".
Analyze this product query or URL: "${queryOrUrl}"
Cleaned hint title: "${fallbackTitle}"

Return ONLY valid JSON (no markdown, no backticks) with this exact structure:
{
  "title": "Clean human-readable product title (no URL slugs, no itmd IDs, max 8 words)",
  "category": "Bottomwear | Apparel | Footwear | Tech | Accessories | Home",
  "basePrice": 495,
  "combos": [
    { "name": "Option 1: Single Store Match", "desc": "short benefit", "price": 495, "mrp": 554, "url": "${FALLBACK_AFFILIATE}" },
    { "name": "Option 2: 2-Pack Value Combo", "desc": "short benefit", "price": 916, "mrp": 1108, "url": "${FALLBACK_AFFILIATE}" },
    { "name": "Option 3: Product + Custom Mug", "desc": "short benefit", "price": 693, "mrp": 914, "url": "${FALLBACK_AFFILIATE}" },
    { "name": "Option 4: Festive Trio Pack", "desc": "short benefit", "price": 1212, "mrp": 1662, "url": "${FALLBACK_AFFILIATE}" },
    { "name": "Option 5: Creator Merch Bundle", "desc": "short benefit", "price": 1460, "mrp": 1998, "url": "${FALLBACK_AFFILIATE}" }
  ]
}
Rules:
- Every price must be >= ${MARGIN_FLOOR}.
- Make prices realistic for India in INR.
- Every mrp must be higher than price.`;

      const gRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.4,
              responseMimeType: "application/json"
            }
          })
        }
      );

      if (gRes.ok) {
        const gJson = await gRes.json();
        const rawText = gJson?.candidates?.[0]?.content?.parts?.[0]?.text || "";
        const parsed = JSON.parse(rawText);

        const combos = (parsed.combos || []).slice(0, 5).map((c, idx) => {
          const price = Math.max(MARGIN_FLOOR, Math.round(Number(c.price) || MARGIN_FLOOR));
          const mrp = Math.max(price + 30, Math.round(Number(c.mrp) || price * 1.15));
          return {
            name: c.name || `Option ${idx + 1}`,
            desc: c.desc || "Margin-protected deal",
            price,
            mrp,
            estEmi: Math.max(42, Math.round(price / 6)),
            url: c.url || FALLBACK_AFFILIATE
          };
        });

        if (combos.length > 0) {
          return res.status(200).json({
            source: "live",
            title: parsed.title || fallbackTitle,
            category: parsed.category || "Apparel",
            images: scrapedImages.slice(0, 4),
            combos
          });
        }
      }
    }

    // 3. Clean server fallback if Gemini key missing or rate-limited
    const base = Math.max(MARGIN_FLOOR, 495);
    return res.status(200).json({
      source: apiKey ? "fallback" : "no-key",
      title: fallbackTitle,
      category: "Apparel",
      images: scrapedImages.slice(0, 4),
      combos: [
        { name: "Option 1: Single Store Match", desc: "Core item + margin guard", price: base, mrp: 554, estEmi: 83, url: FALLBACK_AFFILIATE },
        { name: "Option 2: 2-Pack Value Combo", desc: "Double shareable pack", price: 916, mrp: 1108, estEmi: 153, url: FALLBACK_AFFILIATE },
        { name: "Option 3: Product + Custom Mug", desc: "Gift bundle savings", price: 693, mrp: 914, estEmi: 116, url: FALLBACK_AFFILIATE },
        { name: "Option 4: Festive Trio Pack", desc: "3-item curated combo", price: 1212, mrp: 1662, estEmi: 202, url: FALLBACK_AFFILIATE },
        { name: "Option 5: Creator Merch Bundle", desc: "Best bulk discount", price: 1460, mrp: 1998, estEmi: 243, url: FALLBACK_AFFILIATE }
      ]
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Analyze failed" });
  }
}
