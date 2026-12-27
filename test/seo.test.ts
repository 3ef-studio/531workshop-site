import { describe, it, expect } from "vitest";
import {
  pageMetadata,
  parsePriceRange,
  productJsonLd,
  breadcrumbJsonLd,
  faqJsonLd,
  absoluteUrl,
  DEFAULT_SOCIAL_IMAGE,
} from "@/lib/seo";
import { getAllProducts } from "@/lib/products";
import { GALLERY_IMAGES } from "@/lib/gallery-data";

describe("pageMetadata", () => {
  it("emits complete, page-specific openGraph and twitter objects", () => {
    const m = pageMetadata({
      title: "Small Cutting Board",
      description: "desc",
      path: "/shop/small-board",
      image: "/images/projects/Small-cutting-board.webp",
    });
    expect(m.alternates).toEqual({ canonical: "/shop/small-board" });
    expect(m.openGraph).toMatchObject({
      title: "Small Cutting Board",
      url: "/shop/small-board",
      images: ["/images/projects/Small-cutting-board.webp"],
    });
    expect(m.twitter).toMatchObject({
      card: "summary_large_image",
      title: "Small Cutting Board",
      images: ["/images/projects/Small-cutting-board.webp"],
    });
  });

  it("falls back to the default social image when none (or undefined) is given", () => {
    const m = pageMetadata({ title: "t", description: "d", path: "/x", image: undefined });
    expect(m.openGraph).toMatchObject({ images: [DEFAULT_SOCIAL_IMAGE] });
    expect(m.twitter).toMatchObject({ images: [DEFAULT_SOCIAL_IMAGE] });
  });
});

describe("parsePriceRange", () => {
  it("reads single prices and ranges", () => {
    expect(parsePriceRange("$45")).toEqual({ low: 45, high: 45 });
    expect(parsePriceRange("$175 - $290")).toEqual({ low: 175, high: 290 });
  });
  it("returns null when there is no price", () => {
    expect(parsePriceRange(undefined)).toBeNull();
    expect(parsePriceRange("Request a quote")).toBeNull();
  });
});

describe("productJsonLd", () => {
  const base = { title: "Board", description: "d", path: "/shop/b", image: "/i.webp" };

  it("uses a single Offer for a fixed price", () => {
    const ld = productJsonLd({ ...base, priceDisplay: "$45", purchasable: true });
    expect(ld.image).toBe(absoluteUrl("/i.webp"));
    expect(ld.offers).toMatchObject({
      "@type": "Offer",
      price: "45.00",
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
    });
  });

  it("uses an AggregateOffer for a price range", () => {
    const ld = productJsonLd({ ...base, priceDisplay: "$175 - $290", purchasable: true });
    expect(ld.offers).toMatchObject({ "@type": "AggregateOffer", lowPrice: "175.00", highPrice: "290.00" });
  });

  it("omits the offer for products that are not purchasable", () => {
    const ld = productJsonLd({ ...base, priceDisplay: "$45", purchasable: false });
    expect(ld).not.toHaveProperty("offers");
  });

  it("every catalog product has a readable price", async () => {
    for (const p of await getAllProducts()) {
      expect(parsePriceRange(p.price_display), p.slug).not.toBeNull();
    }
  });
});

describe("breadcrumbJsonLd / faqJsonLd", () => {
  it("numbers breadcrumb items and makes their URLs absolute", () => {
    const ld = breadcrumbJsonLd([
      { name: "Shop", path: "/shop" },
      { name: "Board", path: "/shop/b" },
    ]);
    expect(ld.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Shop", item: absoluteUrl("/shop") },
      { "@type": "ListItem", position: 2, name: "Board", item: absoluteUrl("/shop/b") },
    ]);
  });

  it("maps FAQ items to Question/Answer pairs", () => {
    const ld = faqJsonLd([{ question: "Q?", answer: "A." }]);
    expect(ld.mainEntity).toEqual([
      { "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } },
    ]);
  });
});

describe("gallery → shop links", () => {
  it("every shopProductSlug points at a real product", async () => {
    const slugs = new Set((await getAllProducts()).map((p) => p.slug));
    const linked = GALLERY_IMAGES.filter((g) => g.shopProductSlug);
    expect(linked.length).toBeGreaterThan(0);
    for (const g of linked) {
      expect(slugs.has(g.shopProductSlug!), `${g.slug} → ${g.shopProductSlug}`).toBe(true);
    }
  });
});
