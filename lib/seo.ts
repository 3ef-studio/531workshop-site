// lib/seo.ts
//
// Shared helpers for per-page metadata and JSON-LD structured data.
//
// Why a helper: Next.js merges `metadata` shallowly. A page that sets its own
// `openGraph` or `twitter` object replaces the root layout's object completely
// and does not merge into it. Before this helper, pages that set `openGraph`
// silently lost the default og:image, and pages that didn't set it inherited the
// homepage's og:url. Building every page's metadata through `pageMetadata`
// emits a complete, page-correct set of social tags every time.

import type { Metadata } from "next";
import { SITE } from "./site";

/** Fallback social preview image for pages without a photo of their own. */
export const DEFAULT_SOCIAL_IMAGE = "/images/projects/Cutting-board-collage.webp";

/** The business's own social profiles, as linked in the site footer. */
export const SOCIAL_PROFILES = [
  "https://www.instagram.com/531workshop/",
  "https://www.facebook.com/531Workshop",
  "https://www.tiktok.com/@531Workshop",
];

const ORIGIN = SITE.url.replace(/\/+$/, "");

/** Absolute URL for a site-relative path ("/shop" → "https://…/shop"). */
export function absoluteUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return `${ORIGIN}${path.startsWith("/") ? path : `/${path}`}`;
}

type PageMetadataInput = {
  /** Page title, without the brand; the root layout's template appends it. */
  title: string;
  description: string;
  /** Site-relative canonical path, e.g. "/shop/small-board". */
  path: string;
  /** Site-relative image path; defaults to DEFAULT_SOCIAL_IMAGE. */
  image?: string;
  type?: "website" | "article";
};

export function pageMetadata({
  title,
  description,
  path,
  image = DEFAULT_SOCIAL_IMAGE,
  type = "website",
}: PageMetadataInput): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      title,
      description,
      url: path,
      type,
      siteName: SITE.shortName,
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [image],
    },
  };
}

/** schema.org BreadcrumbList from ordered [name, path] pairs. */
export function breadcrumbJsonLd(items: Array<{ name: string; path: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  };
}

/**
 * Parse a display price ("$45", "$175 - $290") into numbers. Returns null if
 * no price can be read, so callers can leave the offer out rather than
 * publish a wrong one.
 */
export function parsePriceRange(display: string | undefined): { low: number; high: number } | null {
  if (!display) return null;
  const nums = (display.match(/\d+(?:\.\d+)?/g) ?? []).map(Number).filter(Number.isFinite);
  if (nums.length === 0) return null;
  return { low: Math.min(...nums), high: Math.max(...nums) };
}

type ProductJsonLdInput = {
  title: string;
  description: string;
  path: string;
  image?: string;
  priceDisplay?: string;
  /** Only purchasable products get an Offer. */
  purchasable: boolean;
};

/**
 * schema.org Product. Prices come from data/products.json, which the owner
 * keeps in step with Shopify by hand (see docs/TECHNICAL_DEBT.md F3).
 */
export function productJsonLd({
  title,
  description,
  path,
  image,
  priceDisplay,
  purchasable,
}: ProductJsonLdInput) {
  const url = absoluteUrl(path);
  const price = purchasable ? parsePriceRange(priceDisplay) : null;

  let offers: Record<string, unknown> | undefined;
  if (price) {
    const common = {
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      url,
      seller: { "@type": "Organization", name: SITE.shortName },
    };
    offers =
      price.low === price.high
        ? { "@type": "Offer", price: price.low.toFixed(2), ...common }
        : {
            "@type": "AggregateOffer",
            lowPrice: price.low.toFixed(2),
            highPrice: price.high.toFixed(2),
            ...common,
          };
  }

  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: title,
    description,
    url,
    ...(image ? { image: absoluteUrl(image) } : {}),
    brand: { "@type": "Brand", name: SITE.shortName },
    ...(offers ? { offers } : {}),
  };
}

/** schema.org FAQPage. Answers are plain text, so no HTML is emitted. */
export function faqJsonLd(items: Array<{ question: string; answer: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}
