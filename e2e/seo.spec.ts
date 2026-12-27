import { test, expect } from "./fixtures";

/** The <link rel="canonical"> href for the current page, or null. */
async function canonicalHref(page: import("@playwright/test").Page) {
  const link = page.locator('link[rel="canonical"]');
  if ((await link.count()) === 0) return null;
  return link.first().getAttribute("href");
}

test.describe("D1 — per-route canonical URLs", () => {
  const cases: Array<[string, string]> = [
    ["/", "/"],
    ["/about", "/about"],
    ["/faq", "/faq"],
    ["/gallery", "/gallery"],
    ["/gallery/tables", "/gallery/tables"],
    ["/gallery/tables/live-edge-coffee-table", "/gallery/tables/live-edge-coffee-table"],
    ["/shop", "/shop"],
    ["/contact", "/contact"],
    ["/shop/small-board", "/shop/small-board"],
  ];

  for (const [route, expectedPath] of cases) {
    test(`${route} canonicalizes to ${expectedPath}`, async ({ page }) => {
      await page.goto(route);
      const href = await canonicalHref(page);
      expect(href, `${route} should emit a canonical link`).toBeTruthy();
      expect(new URL(href!).pathname).toBe(expectedPath);
    });
  }

  test("interior pages no longer canonicalize to the homepage", async ({ page }) => {
    for (const route of ["/about", "/faq", "/gallery", "/shop", "/contact", "/shop/small-board"]) {
      await page.goto(route);
      const href = await canonicalHref(page);
      expect(new URL(href!).pathname, `${route} must not point at "/"`).not.toBe("/");
    }
  });

  test("a second product detail page emits its own canonical", async ({ page }) => {
    await page.goto("/shop/large-endgrain-board");
    const href = await canonicalHref(page);
    expect(new URL(href!).pathname).toBe("/shop/large-endgrain-board");
  });

  test("a second gallery category and project page emit their own canonicals", async ({
    page,
  }) => {
    await page.goto("/gallery/cutting-boards");
    expect(new URL((await canonicalHref(page))!).pathname).toBe("/gallery/cutting-boards");

    await page.goto("/gallery/cutting-boards/checkerboard-cutting-board");
    expect(new URL((await canonicalHref(page))!).pathname).toBe(
      "/gallery/cutting-boards/checkerboard-cutting-board"
    );
  });

  test("the ?confirmed query variant of /contact still canonicalizes to /contact", async ({
    page,
  }) => {
    await page.goto("/contact?confirmed=1");
    const href = await canonicalHref(page);
    expect(new URL(href!).pathname).toBe("/contact");
    expect(new URL(href!).search).toBe("");
  });
});

test.describe("D2 — sitemap.xml and robots.txt", () => {
  test("sitemap.xml is generated and lists public routes + product pages", async ({
    request,
  }) => {
    const res = await request.get("/sitemap.xml");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("xml");

    const body = await res.text();
    for (const path of ["/about", "/faq", "/gallery", "/shop", "/contact"]) {
      expect(body).toContain(`<loc>http://localhost:3000${path}</loc>`);
    }
    // product detail routes derived from data/products.json
    expect(body).toContain("<loc>http://localhost:3000/shop/small-board</loc>");
    expect(body).toContain("<loc>http://localhost:3000/shop/large-endgrain-board</loc>");
    // gallery category + project routes derived from lib/gallery-data.ts
    expect(body).toContain("<loc>http://localhost:3000/gallery/tables</loc>");
    expect(body).toContain(
      "<loc>http://localhost:3000/gallery/tables/live-edge-coffee-table</loc>"
    );
    // excluded
    expect(body).not.toContain("/gallery1");
    expect(body).not.toContain("/gallery2");
    expect(body).not.toContain("/api/");
  });

  test("/gallery2 permanently redirects to /gallery", async ({ request }) => {
    const res = await request.get("/gallery2", { maxRedirects: 0 });
    expect([301, 308]).toContain(res.status());
    expect(res.headers()["location"]).toContain("/gallery");
  });

  test("legacy /shop/p/* paths permanently redirect to /shop", async ({ request }) => {
    const res = await request.get("/shop/p/cedar-bar-table", { maxRedirects: 0 });
    expect([301, 308]).toContain(res.status());
    expect(res.headers()["location"]).toContain("/shop");
  });

  test("robots.txt is generated and references the sitemap", async ({ request }) => {
    const res = await request.get("/robots.txt");
    expect(res.status()).toBe(200);

    const body = await res.text();
    expect(body).toMatch(/User-Agent:\s*\*/i);
    expect(body).toMatch(/Allow:\s*\//i);
    expect(body).toMatch(/Sitemap:\s*http:\/\/localhost:3000\/sitemap\.xml/i);
  });
});

test.describe("G4 — security headers", () => {
  test("every page response carries the baseline security headers", async ({ request }) => {
    const res = await request.get("/");
    const headers = res.headers();

    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["permissions-policy"]).toContain("camera=()");
    expect(headers["content-security-policy"]).toBeTruthy();
  });

  test("the CSP explicitly allow-lists the third-party hosts this site actually loads from", async ({ request }) => {
    const res = await request.get("/");
    const csp = res.headers()["content-security-policy"];

    // Shopify Buy Button SDK (script) + its internal telemetry (connect) +
    // its embedded iframe, GA (script/connect), YouTube (frame).
    expect(csp).toContain("sdks.shopifycdn.com");
    expect(csp).toContain("monorail-edge.shopifysvc.com");
    expect(csp).toContain("otlp-http-production.shopifysvc.com");
    expect(csp).toContain("googletagmanager.com");
    expect(csp).toContain("youtube-nocookie.com");
    expect(csp).toContain("object-src 'none'");
  });

  test("API routes also carry the security headers", async ({ request }) => {
    const res = await request.get("/robots.txt");
    expect(res.headers()["x-content-type-options"]).toBe("nosniff");
  });
});

test.describe("Social tags, structured data and llms.txt (2026-12 SEO fixes)", () => {
  async function meta(page: import("@playwright/test").Page, attr: string, key: string) {
    const el = page.locator(`meta[${attr}="${key}"]`);
    return (await el.count()) ? el.first().getAttribute("content") : null;
  }

  async function jsonLdTypes(page: import("@playwright/test").Page) {
    const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
    return blocks.map((b) => JSON.parse(b)["@type"] as string);
  }

  test("product and gallery pages carry their own og:image and twitter title", async ({ page }) => {
    const cases: Array<[string, string]> = [
      ["/shop/small-board", "Small-cutting-board"],
      ["/gallery/tables/live-edge-coffee-table", ".webp"],
      ["/gallery/tables", ".webp"],
    ];
    for (const [route, imageHint] of cases) {
      await page.goto(route);
      const og = await meta(page, "property", "og:image");
      expect(og, `${route} og:image`).toContain(imageHint);
      const twTitle = await meta(page, "name", "twitter:title");
      const ogTitle = await meta(page, "property", "og:title");
      expect(twTitle, `${route} twitter:title`).toBe(ogTitle);
    }
  });

  test("interior pages' og:url is their own URL, not the homepage", async ({ page }) => {
    for (const route of ["/about", "/faq", "/contact", "/shop", "/gallery"]) {
      await page.goto(route);
      const url = await meta(page, "property", "og:url");
      expect(new URL(url!).pathname, route).toBe(route);
    }
  });

  test("no agency twitter:creator tag", async ({ page }) => {
    await page.goto("/");
    expect(await meta(page, "name", "twitter:creator")).toBeNull();
  });

  test("structured data: Product + breadcrumbs, FAQPage, LocalBusiness profiles", async ({ page }) => {
    await page.goto("/shop/large-endgrain-board");
    expect(await jsonLdTypes(page)).toEqual(
      expect.arrayContaining(["LocalBusiness", "Product", "BreadcrumbList"])
    );

    await page.goto("/faq");
    expect(await jsonLdTypes(page)).toContain("FAQPage");

    await page.goto("/");
    const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
    const business = blocks.map((b) => JSON.parse(b)).find((d) => d["@type"] === "LocalBusiness");
    expect(business.sameAs).toEqual(
      expect.arrayContaining(["https://www.instagram.com/531workshop/"])
    );
    expect(business).not.toHaveProperty("aggregateRating");
  });

  test("gallery project titles are distinct from shop titles, with a link to the shop", async ({
    page,
  }) => {
    await page.goto("/gallery/cutting-boards/large-end-grain-cutting-board");
    await expect(page).toHaveTitle(/Custom Project/);
    await expect(page.getByRole("link", { name: "Buy this board" })).toHaveAttribute(
      "href",
      "/shop/large-endgrain-board"
    );
  });

  test("/gallery1 permanently redirects to /gallery", async ({ request }) => {
    const res = await request.get("/gallery1", { maxRedirects: 0 });
    expect([301, 308]).toContain(res.status());
    expect(res.headers()["location"]).toContain("/gallery");
  });

  test("/llms.txt describes the business with absolute links", async ({ request }) => {
    const res = await request.get("/llms.txt");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("text/plain");
    const body = await res.text();
    expect(body).toMatch(/^# 531 Workshop/);
    expect(body).toContain("Chicagoland");
    expect(body).toContain("http://localhost:3000/shop/small-board");
  });
});
