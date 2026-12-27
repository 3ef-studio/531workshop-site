// components/JsonLd.tsx
//
// Renders a schema.org JSON-LD block. "<" is escaped to \u003c so a value can
// never close the <script> element early. Data passed here is static,
// build-time site content, never user input, but the escape keeps it safe if
// that ever changes.

type JsonLdProps = { data: Record<string, unknown> };

export default function JsonLd({ data }: JsonLdProps) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }}
    />
  );
}
