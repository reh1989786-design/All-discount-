export default async function handler(req, res) {
  const input = String(req.query.q || "").trim();
  if (!input) {
    return res.status(400).json({ ok: false, error: "Missing q" });
  }

  let title = input;
  let price = null;
  let source = "text";

  const priceMatch = input.match(/(?:₹|rs\.?|inr)\s*([0-9,]+(?:\.[0-9]+)?)/i);
  if (priceMatch) {
    price = Number(priceMatch[1].replace(/,/g, ""));
  }

  const isUrl = /^https?:\/\//i.test(input);
  if (isUrl) {
    source = "url";
    try {
      const urlObj = new URL(input);
      const slug = decodeURIComponent(urlObj.pathname)
        .replace(/\/(dp|p|itm|product)\//gi, " ")
        .replace(/[-_/]+/g, " ")
        .replace(/\b(ref|utm|affid|tag|ppid|lid|sr_\d+_\d+)\b.*$/i, "")
        .trim();
      if (slug.length > 3) title = slug;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(input, {
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36",
          "Accept-Language": "en-IN,en;q=0.9,hi;q=0.8"
        }
      });
      clearTimeout(timer);

      if (resp.ok) {
        const html = await resp.text();
        const ogTitle =
          html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
          html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
        if (ogTitle && !/captcha|robot|access denied/i.test(ogTitle)) {
          title = ogTitle.replace(/\s*[-|–]\s*(Amazon|Flipkart|Meesho|Myntra|Ajio).*$/i, "").trim();
        }

        const metaPrice =
          html.match(/["'](?:price|priceAmount|sellingPrice)["']\s*[:=]\s*["']?([0-9,]+(?:\.[0-9]+)?)/i)?.[1] ||
          html.match(/₹\s*([0-9,]{2,7})/)?.[1];
        if (!price && metaPrice) {
          price = Number(metaPrice.replace(/,/g, ""));
        }
      }
    } catch {
      // Sites often block server fetches; slug + user price fallback keeps it working.
    }
  }

  return res.status(200).json({
    ok: true,
    source,
    title: title.replace(/\s+/g, " ").trim(),
    price: Number.isFinite(price) && price > 0 ? price : null
  });
}
