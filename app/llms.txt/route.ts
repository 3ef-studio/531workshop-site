// app/llms.txt/route.ts
//
// /llms.txt — a plain-text summary of the business for AI assistants and
// LLM-based search (format: https://llmstxt.org). Built from the same data as
// the site (products, gallery categories, FAQ), so it stays in step with the
// pages it describes. Static at build time.

import { SITE } from "@/lib/site";
import { getAllProducts } from "@/lib/products";
import { CATEGORIES, getGalleryItemsByCategory } from "@/lib/gallery-data";
import { faqItems } from "@/lib/faq-data";
import { SOCIAL_PROFILES, absoluteUrl } from "@/lib/seo";

export const dynamic = "force-static";

/** FAQ answers worth repeating here: how custom work is quoted and scheduled. */
const CUSTOM_WORK_QUESTIONS = [
  "How do you price custom work?",
  "What’s your typical lead time for custom projects?",
  "Is a deposit required?",
  "Do you deliver or ship finished pieces?",
  "Do you offer installation services?",
  "How do I request a quote?",
];

const clean = (text: string) => text.replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ").trim();

export async function GET() {
  const products = await getAllProducts();
  const customFaq = CUSTOM_WORK_QUESTIONS.map((q) => faqItems.find((f) => f.question === q)).filter(
    (f): f is (typeof faqItems)[number] => Boolean(f)
  );

  const lines = [
    `# ${SITE.shortName}`,
    "",
    `> ${SITE.description}`,
    "",
    `${SITE.shortName} is a small woodworking shop that designs, builds and installs custom hardwood furniture (tables, cabinets, built-ins, shelving and commercial pieces) for homes and businesses across Chicagoland, and sells handmade cutting boards online. There is no public showroom or street address; custom projects start with an inquiry through the contact form.`,
    "",
    "- Service area: Chicagoland and surrounding areas (custom furniture); cutting boards are sold online and shipped",
    "- Phone: +1-630-638-5504",
    "- Email: 531workshop@gmail.com",
    `- Start a custom project: ${absoluteUrl("/contact")}`,
    "",
    "## Custom furniture",
    "",
    `- [Project gallery](${absoluteUrl("/gallery")}): past custom projects, grouped by type`,
    ...CATEGORIES.map(
      (c) =>
        `- [${c.label}](${absoluteUrl(`/gallery/${c.value}`)}): ${getGalleryItemsByCategory(c.value).length} past projects`
    ),
    "",
    "## How custom work is quoted",
    "",
    ...customFaq.map((f) => `- ${f.question} ${clean(f.answer)}`),
    "",
    "## Shop: handmade cutting boards",
    "",
    ...products.map(
      (p) =>
        `- [${p.title}](${absoluteUrl(`/shop/${p.slug}`)}): ${clean(p.summary)}${p.price_display ? `, ${p.price_display}` : ""}`
    ),
    "",
    "## More",
    "",
    `- [About](${absoluteUrl("/about")}): the workshop and how it works`,
    `- [FAQ](${absoluteUrl("/faq")}): board care, shipping, returns, engraving, wood species, custom projects`,
    ...SOCIAL_PROFILES.map((url) => `- Social: ${url}`),
    "",
  ];

  return new Response(lines.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
