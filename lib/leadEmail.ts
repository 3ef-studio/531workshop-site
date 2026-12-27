// lib/leadEmail.ts
//
// Pieces of the internal (owner-facing) lead emails shared by
// app/api/contact/verify/route.ts (the "New verified inquiry" notification)
// and app/api/contact/route.ts (the follow-up notification for a confirmed
// lead — see lib/leadRevisions.ts).

import { escapeHtml, emailDocument } from "@/lib/email";
import type { LeadRevision } from "@/lib/leadRevisions";

/**
 * Presentation-only phone formatting for the internal email. Never touches
 * the stored value. Recognizes a plain 10-digit US number, or an 11-digit
 * number with a leading US country code (1). Anything else is returned
 * trimmed but otherwise as entered, rather than guessed at.
 */
export function formatPhoneForDisplay(rawPhone: string): string {
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/\D/g, "");

  let tenDigits: string | null = null;
  if (digits.length === 10) {
    tenDigits = digits;
  } else if (digits.length === 11 && digits.startsWith("1")) {
    tenDigits = digits.slice(1);
  }

  if (!tenDigits) return trimmed;
  return `(${tenDigits.slice(0, 3)}) ${tenDigits.slice(3, 6)}-${tenDigits.slice(6)}`;
}

/**
 * Formats a stored (UTC) timestamp for the business's local timezone.
 * Uses the IANA tz database via Intl so DST is handled correctly — never
 * calculated manually. Only affects display; the stored timestamp is
 * untouched.
 */
export function formatBusinessTimestamp(dateLike: string | Date): string {
  const date = new Date(dateLike);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

/**
 * "Earlier version" section for the verified-inquiry notification: the
 * messages a customer replaced before confirming, newest first, so the owner
 * sees everything that was submitted and not just the final text.
 */
export function renderEarlierVersions(revisions: LeadRevision[]): { html: string; text: string } {
  const superseded = revisions.filter((r) => r.kind === "superseded").reverse();
  if (superseded.length === 0) return { html: "", text: "" };

  const heading = superseded.length === 1 ? "Earlier version" : "Earlier versions";
  const html = `
    <p style="margin:16px 0 6px;color:#555;"><strong>${heading}</strong> (replaced by the customer before confirming):</p>
    ${superseded
      .map(
        (r) => `<div style="margin:0 0 8px;padding:10px 12px;border:1px dashed #ccc;border-radius:12px;color:#555;white-space:pre-wrap;">${escapeHtml(r.message.trim())}<div style="margin-top:6px;font-size:12px;color:#888;">Replaced ${escapeHtml(formatBusinessTimestamp(r.at))}</div></div>`,
      )
      .join("\n")}
  `;
  const text =
    `\n${heading} (replaced by the customer before confirming):\n` +
    superseded
      .map((r) => `---\n${r.message.trim()}\n(Replaced ${formatBusinessTimestamp(r.at)})`)
      .join("\n") +
    "\n";
  return { html, text };
}

export type FollowUpLead = {
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  message: string;
  createdAt: string | Date;
};

/** The follow-up notification sent to the owner for an already-confirmed lead. */
export function buildFollowUpEmail(
  lead: FollowUpLead,
  followUps: LeadRevision[],
): { subject: string; html: string; text: string } {
  const name = [lead.firstName, lead.lastName].filter(Boolean).join(" ").trim();
  // Plain text, never HTML-escaped: a subject header isn't HTML.
  const subject = `Follow-up from ${name || lead.email} — 531 Workshop`;
  const displayName = name || "—";
  const displayPhone = lead.phone ? formatPhoneForDisplay(lead.phone) : "—";
  const submitted = formatBusinessTimestamp(lead.createdAt);
  const note =
    "Sent from the same email address after this inquiry was confirmed. The follow-up itself was not separately confirmed.";
  const label = followUps.length === 1 ? "Follow-up message" : "Follow-up messages";

  const bodyHtml = `
    <h2 style="margin:0 0 12px;">${escapeHtml(label)}</h2>
    <p style="margin:0 0 16px;color:#777;font-size:13px;">${escapeHtml(note)}</p>
    <p style="margin:0 0 8px;"><strong>Name:</strong> ${escapeHtml(displayName)}</p>
    <p style="margin:0 0 8px;"><strong>Email:</strong> ${escapeHtml(lead.email)}</p>
    <p style="margin:0 0 16px;"><strong>Phone:</strong> ${escapeHtml(displayPhone)}</p>
    ${followUps
      .map(
        (r) => `<div style="margin:0 0 8px;padding:12px;border:1px solid #ddd;border-radius:12px;white-space:pre-wrap;">${escapeHtml(r.message.trim())}<div style="margin-top:6px;font-size:12px;color:#888;">Sent ${escapeHtml(formatBusinessTimestamp(r.at))}</div></div>`,
      )
      .join("\n")}
    <p style="margin:16px 0 6px;color:#555;"><strong>Original message</strong> (submitted ${escapeHtml(submitted)}):</p>
    <div style="padding:10px 12px;border:1px dashed #ccc;border-radius:12px;color:#555;white-space:pre-wrap;">${escapeHtml(lead.message.trim())}</div>
  `;

  // Plain text is NOT HTML-escaped — it's rendered as-is.
  const text = `${label}

${note}

Name: ${displayName}
Email: ${lead.email}
Phone: ${displayPhone}

${followUps.map((r) => `${r.message.trim()}\n(Sent ${formatBusinessTimestamp(r.at)})`).join("\n---\n")}

Original message (submitted ${submitted}):
${lead.message.trim()}
`;

  return { subject, html: emailDocument(subject, bodyHtml), text };
}
