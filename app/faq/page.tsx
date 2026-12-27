// app/faq/page.tsx
import { Metadata } from "next";
import { pageMetadata, faqJsonLd } from "@/lib/seo";
import JsonLd from "@/components/JsonLd";
import { faqItems } from "@/lib/faq-data";

export const metadata: Metadata = pageMetadata({
  title: "Frequently Asked Questions",
  description:
    "Answers to common questions about cutting boards and custom woodworking projects, materials, lead times, and ordering from 531 Workshop.",
  path: "/faq",
});

export default function FaqPage() {
  return (
    <main className="mx-auto max-w-4xl px-6 py-12 sm:py-16">
      <JsonLd data={faqJsonLd(faqItems)} />

      <header className="mb-8">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
        Frequently Asked Questions
      </h1>

      <p className="mt-4 max-w-prose text-base text-muted-foreground">
        Answers to common questions about custom projects, materials, lead times,
        and ordering. If you don’t see what you’re looking for, feel free to get
        in touch.
      </p>
      </header>
      <div className="space-y-4">
        {faqItems.map((item, index) => (
          <details
            key={index}
            className="group rounded-lg border border-border bg-background p-4"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between font-medium">
              {item.question}
              <span
                aria-hidden
                className="ml-4 transition-transform duration-200 group-open:rotate-180"
              >
                ▾
              </span>
            </summary>

            <p className="mt-3 whitespace-pre-line text-sm text-muted-foreground">
              {item.answer}
            </p>
          </details>
        ))}
      </div>
    
  </main>
  );
}
