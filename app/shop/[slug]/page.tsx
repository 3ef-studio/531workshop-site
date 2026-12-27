// app/shop/[slug]/page.tsx

import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getProductBySlug } from "@/lib/products";
import Link from "next/link";
import Image from "next/image";
import ShopifyProductBuyButton from "@/components/shopify/ShopifyProductBuyButton";
import JsonLd from "@/components/JsonLd";
import { pageMetadata, productJsonLd, breadcrumbJsonLd } from "@/lib/seo";
import type { Product } from "@/types/product";

type Params = { slug: string };
type PageProps = { params: Promise<Params> }; // params is a Promise

type VariantConfig =
  | {
      label?: string;
      options?: unknown[];
    }
  | undefined;

function hasVariants(variants: VariantConfig): boolean {
  if (!variants) return false;
  if (typeof variants !== "object" || variants === null) return false;
  if (!("options" in variants)) return false;

  const options = (variants as { options?: unknown[] }).options;
  return Array.isArray(options) && options.length > 0;
}

/**
 * Search/social description. A product's `summary` is only its size (e.g.
 * "8” x 12” x ¾” thick cutting board"), which is too thin on its own, so it is
 * framed with what every board shares: handmade, hardwood, food-safe finish.
 */
function productDescription(product: Product): string {
  const summary = product.summary?.trim().replace(/[.\s]+$/, "");
  const lead = summary ? `${product.title}: ${summary}.` : `${product.title}.`;
  return `${lead} Handmade from hand-selected hardwoods by 531 Workshop in Chicagoland and finished with food-safe oil.`;
}

function isProductPurchasable(product: Product): boolean {
  return (
    product.status === "available" &&
    typeof product.shopify_product_id === "string" &&
    product.shopify_product_id.length > 0
  );
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) return {};

  return pageMetadata({
    title: product.title,
    description: productDescription(product),
    path: `/shop/${slug}`,
    image: product.image_hero ?? product.image_thumb,
  });
}

export default async function ProductDetailPage({ params }: PageProps) {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) notFound();

  const {
    title,
    summary,
    price_display,
    badges = [],
    cta_primary,
    pricing,
    features,
    status,
    shopify_product_id,
    image_hero,
    image_thumb,
    variants,
  } = product as typeof product & {
    shopify_product_id?: string;
    shopify_handle?: string;
    variants?: VariantConfig;
  };

  const heroSrc = image_hero ?? image_thumb;

  const isRapid = pricing?.provider === "rapidapi";
  const tiers =
    isRapid && "tiers" in (pricing ?? {}) ? (pricing?.tiers ?? []) : [];

  const isPurchasable = isProductPurchasable(product);

  const showOptions = hasVariants(variants);

  // Use the custom configurable UI only when:
  // - the product is purchasable
  // - it has variants
  // - we have a Shopify handle in products.json
 

  return (
    <main className="mx-auto max-w-4xl px-6 py-12 sm:py-16 space-y-8">
      <JsonLd
        data={productJsonLd({
          title,
          description: productDescription(product),
          path: `/shop/${slug}`,
          image: heroSrc,
          priceDisplay: price_display,
          purchasable: isPurchasable,
        })}
      />
      <JsonLd
        data={breadcrumbJsonLd([
          { name: "Shop", path: "/shop" },
          { name: title, path: `/shop/${slug}` },
        ])}
      />
      <nav className="text-sm text-muted-foreground">
        <Link href="/shop" className="underline-offset-2 hover:underline">
          Shop
        </Link>
        <span className="mx-2">/</span>
        <span className="text-white/80">{title}</span>
      </nav>

      {/* Hero image */}
      {heroSrc ? (
        <div className="ui-card overflow-hidden">
          <div className="relative w-full aspect-21/9">
            <Image
              src={heroSrc}
              alt={title}
              fill
              priority
              className="object-cover"
              sizes="100vw"
            />
          </div>
        </div>
      ) : null}

      <header className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {badges.map((b) => (
            <span
              key={b}
              className="text-[11px] px-2 py-1 rounded-full bg-white/5 text-white/80"
            >
              {b}
            </span>
          ))}
          {isRapid && (
            <span className="text-[10px] px-2 py-1 rounded-full bg-white/5 text-white/60">
              RapidAPI
            </span>
          )}
          {status === "coming-soon" && (
            <span className="text-[10px] px-2 py-1 rounded-full bg-white/5 text-white/60">
              Coming Soon
            </span>
          )}
          {showOptions && (
            <span className="text-[10px] px-2 py-1 rounded-full bg-white/5 text-white/60">
              Select options
            </span>
          )}
        </div>

        <h1 className="text-3xl font-semibold">{title}</h1>

        {summary ? (
          <p className="text-muted-foreground max-w-2xl">{summary}</p>
        ) : null}

        {(price_display || (isRapid && tiers[0]?.price_month)) && !showOptions ? (
          <div className="text-sm font-medium">
            {price_display ?? `From $${tiers[0]?.price_month}/mo`}
          </div>
        ) : null}

        {/* PDP CTA area:
            - Purchasable (available + shopify_product_id): show add-to-cart + qty
            - Otherwise (and not coming-soon): show cta_primary (e.g., Request a quote)
        */}
        {status !== "coming-soon" ? (
          isPurchasable ? (
            <div className="pt-2">
              <ShopifyProductBuyButton
                productId={shopify_product_id!}
                buttonText="Add to cart"
                checkoutText="Checkout"
                borderRadiusPx={10}
                showOptions={showOptions}
                showPrice={showOptions} // show live variant price only when variants exist
              />
            </div>
          ) : cta_primary ? (
            <Link
              href={cta_primary.url}
              className="inline-flex items-center rounded-xl px-4 py-2 bg-accent text-accent-foreground font-medium"
            >
              {cta_primary.label}
            </Link>
          ) : null
        ) : null}

      </header>

      {isRapid && tiers.length > 0 ? (
        <section className="max-w-lg rounded-2xl bg-card border border-white/5 p-5 space-y-3">
          <h2 className="text-lg font-semibold">Pricing Tiers</h2>
          <div className="divide-y divide-white/10">
            {tiers.map((t) => (
              <div key={t.name} className="py-3 flex items-center justify-between">
                <div className="text-sm">
                  <div className="font-medium">{t.name}</div>
                  {t.rate_limit ? (
                    <div className="text-muted-foreground">{t.rate_limit}</div>
                  ) : null}
                </div>
                <div className="text-sm">
                  {typeof t.price_month === "number" ? `$${t.price_month}/mo` : ""}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {features && features.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Details</h2>
          <ul className="list-disc pl-6 space-y-1 text-muted-foreground">
            {features.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
