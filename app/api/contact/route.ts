export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { Pool, type PoolClient } from "pg";
import { Resend } from "resend";
import crypto from "crypto";
import { findGalleryProjectBySlug } from "@/lib/gallery-data";
import { isProjectType, isTimeframe, MAX_DIMENSIONS_LENGTH } from "@/lib/contactOptions";
import {
  MAX_MESSAGE_LENGTH,
  MIN_MESSAGE_LENGTH,
  messageHasNoWhitespace,
} from "@/lib/contactValidation";
import { emailBaseUrl, emailReplyTo, emailDocument } from "@/lib/email";
import { buildFollowUpEmail, type FollowUpLead } from "@/lib/leadEmail";
import {
  parseRevisions,
  planMerge,
  type LeadRevision,
  type MergeSubmission,
} from "@/lib/leadRevisions";

/**
 * The one response every accepted-looking submission gets — new lead,
 * honeypot, capped, or merged into an existing lead — so the response never
 * reveals which happened (e.g. that an address already has a pending
 * request). The second sentence covers the merge case for a real customer.
 */
const SUCCESS_MESSAGE =
  "Submitted. Please check your email to confirm. If you already received a confirmation link, it still works.";

type ContactPayload = {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  message?: string;
  /** Optional project context. Only the slug is trusted from the client —
   *  title/category are always re-derived server-side from Gallery data. */
  projectSlug?: string;
  projectType?: string;
  dimensions?: string;
  timeframe?: string;
  /**
   * Honeypot. A hidden field a real visitor never sees or fills — see
   * components/ContactForm.tsx. Any non-empty value here is treated as an
   * automated submission (docs/CONTACT_SPAM_INVESTIGATION.md).
   */
  referenceId?: string;
};

/**
 * Structured project context stored alongside a lead. Built entirely
 * server-side: gallery* fields come from looking up the submitted slug
 * against the trusted Gallery catalog (never from client-supplied title/
 * category), and projectType/timeframe are validated against known values.
 * Only populated keys are included — no empty-string clutter.
 */
function buildProjectContext(body: ContactPayload): Record<string, string> | null {
  const context: Record<string, string> = {};

  if (body.projectSlug) {
    const item = findGalleryProjectBySlug(body.projectSlug.trim());
    if (item) {
      context.gallerySlug = item.slug;
      context.galleryTitle = item.title ?? item.alt;
      context.galleryCategory = item.category;
    }
    // An unknown/stale slug is silently ignored — the submission still
    // succeeds as a normal inquiry.
  }

  const projectType = (body.projectType || "").trim();
  if (projectType && isProjectType(projectType)) {
    context.projectType = projectType;
  }

  const dimensions = (body.dimensions || "").trim().slice(0, MAX_DIMENSIONS_LENGTH);
  if (dimensions) {
    context.dimensions = dimensions;
  }

  const timeframe = (body.timeframe || "").trim();
  if (timeframe && isTimeframe(timeframe)) {
    context.timeframe = timeframe;
  }

  return Object.keys(context).length > 0 ? context : null;
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || process.env.POSTGRES_URL,
  ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false },
});

const resend = new Resend(process.env.RESEND_API_KEY);

function truncate(value: string | undefined, max: number): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/**
 * Records a rejected contact submission for manual review — a safety net so
 * a false positive in the spam filter (see docs/TECHNICAL_DEBT.md A1) can be
 * caught and the customer followed up with by hand, rather than silently
 * lost. Purely diagnostic: never creates a lead, never sends email, and a
 * failure here must never affect the response already decided for the
 * requester (hence the internal try/catch). Fields are truncated defensively
 * since this path can run before the normal length validation does (the
 * honeypot check fires first).
 */
async function logRejectedSubmission(
  reason: "honeypot" | "message_no_whitespace" | "recipient_rate_limited",
  body: ContactPayload,
  req: Request
) {
  try {
    const referer = req.headers.get("referer") || null;
    const userAgent = req.headers.get("user-agent") || null;
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      null;

    await pool.query(
      `
      INSERT INTO app.contact_rejections
        (reason, first_name, last_name, email, phone, message, honeypot_value,
         project_slug, project_type, dimensions, timeframe, referer, ip, user_agent)
      VALUES
        ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      `,
      [
        reason,
        truncate(body.firstName, 200),
        truncate(body.lastName, 200),
        truncate(body.email, 200),
        truncate(body.phone, 50),
        truncate(body.message, MAX_MESSAGE_LENGTH),
        truncate(body.referenceId, 200),
        truncate(body.projectSlug, 200),
        truncate(body.projectType, 50),
        truncate(body.dimensions, MAX_DIMENSIONS_LENGTH),
        truncate(body.timeframe, 50),
        referer,
        ip,
        userAgent,
      ]
    );
  } catch (err) {
    console.error("Failed to log rejected contact submission:", err);
  }
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

function isValidEmail(email: string) {
  // good-enough validation (keep it simple)
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function generateToken() {
  // URL-safe token (no padding)
  return crypto.randomBytes(32).toString("base64url");
}

function hashToken(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

type LockedLead = FollowUpLead & { id: string };

type MergeResult =
  | { kind: "reject" }
  | { kind: "merged" }
  | { kind: "follow_up"; lead: LockedLead; notify: LeadRevision[] };

/**
 * Applies a capped submission to the address's most recent lead (the one
 * whose confirmation token is still live). Runs inside the caller's
 * transaction; `FOR UPDATE OF l` serializes it against a concurrent merge or
 * a concurrent confirm on the same lead (verify/route.ts locks the same row),
 * so "is it confirmed yet?" and the update agree.
 */
async function mergeIntoRecentLead(
  client: PoolClient,
  email: string,
  sub: MergeSubmission
): Promise<MergeResult> {
  const found = await client.query<{
    id: string;
    email: string;
    first_name: string | null;
    last_name: string | null;
    phone: string | null;
    message: string;
    verified: boolean;
    project_context: Record<string, string> | null;
    revisions: unknown;
    created_at: string;
  }>(
    `
    SELECT l.id, l.email, l.first_name, l.last_name, l.phone, l.message, l.verified,
           l.project_context, l.revisions, l.created_at
    FROM app.email_verification_tokens t
    JOIN app.leads l ON l.id = t.lead_id
    WHERE t.email = $1 AND t.expires_at > now()
    ORDER BY t.expires_at DESC
    LIMIT 1
    FOR UPDATE OF l
    `,
    [email]
  );

  const row = found.rows[0];
  if (!row) return { kind: "reject" };

  const plan = planMerge(
    {
      firstName: row.first_name,
      lastName: row.last_name,
      phone: row.phone,
      message: row.message,
      verified: row.verified,
      projectContext: row.project_context,
      revisions: parseRevisions(row.revisions),
    },
    sub,
    new Date()
  );

  switch (plan.kind) {
    case "reject":
      return { kind: "reject" };
    case "duplicate":
      return { kind: "merged" };
    case "supersede":
      await client.query(
        `
        UPDATE app.leads
        SET first_name = $2, last_name = $3, phone = $4, message = $5,
            project_context = $6, revisions = $7
        WHERE id = $1
        `,
        [
          row.id,
          plan.fields.firstName,
          plan.fields.lastName,
          plan.fields.phone,
          plan.fields.message,
          plan.fields.projectContext ? JSON.stringify(plan.fields.projectContext) : null,
          JSON.stringify(plan.revisions),
        ]
      );
      return { kind: "merged" };
    case "follow_up":
      await client.query(`UPDATE app.leads SET revisions = $2 WHERE id = $1`, [
        row.id,
        JSON.stringify(plan.revisions),
      ]);
      return {
        kind: "follow_up",
        notify: plan.notify,
        lead: {
          id: row.id,
          email: row.email,
          firstName: row.first_name,
          lastName: row.last_name,
          phone: row.phone,
          message: row.message,
          createdAt: row.created_at,
        },
      };
  }
}

/**
 * Emails the owner about a follow-up on an already-confirmed lead. Runs after
 * COMMIT: the follow-up is already saved, so a send failure is logged rather
 * than turned into an error the customer would see (and resubmit over).
 */
async function sendFollowUpNotification(lead: LockedLead, followUps: LeadRevision[]) {
  const to = process.env.CONTACT_TO_EMAIL;
  const from = process.env.EMAIL_FROM;
  if (!to || !from || !process.env.RESEND_API_KEY) {
    console.warn("Skipping follow-up email: missing CONTACT_TO_EMAIL and/or EMAIL_FROM and/or RESEND_API_KEY.");
    return;
  }
  try {
    const { subject, html, text } = buildFollowUpEmail(lead, followUps);
    const { error } = await resend.emails.send({ from, to, subject, html, text, replyTo: lead.email });
    if (error) console.error(`Follow-up email for lead ${lead.id} failed:`, error);
  } catch (err) {
    console.error(`Follow-up email for lead ${lead.id} failed:`, err);
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as ContactPayload;

    // Honeypot check comes first, before any other validation. A real
    // visitor's browser never populates this hidden field, so any non-empty
    // value here is treated as automated: respond exactly as a normal
    // successful submission would, but skip all real work — no DB
    // transaction, no verification token, no Resend call — so the submitter
    // gets no signal that anything was detected.
    if ((body.referenceId || "").trim().length > 0) {
      await logRejectedSubmission("honeypot", body, req);
      return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE });
    }

    const firstName = (body.firstName || "").trim();
    const lastName = (body.lastName || "").trim();
    const emailRaw = (body.email || "").trim();
    const phone = (body.phone || "").trim();
    const message = (body.message || "").trim();

    if (!emailRaw || !isValidEmail(emailRaw)) {
      return NextResponse.json({ ok: false, error: "Please enter a valid email." }, { status: 400 });
    }
    if (!message || message.length < MIN_MESSAGE_LENGTH) {
      return NextResponse.json(
        { ok: false, error: `Please share a few more details (at least ${MIN_MESSAGE_LENGTH} characters).` },
        { status: 400 }
      );
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json(
        { ok: false, error: `Please shorten your message (${MAX_MESSAGE_LENGTH} characters max).` },
        { status: 400 }
      );
    }
    if (messageHasNoWhitespace(message)) {
      await logRejectedSubmission("message_no_whitespace", body, req);
      return NextResponse.json({ ok: false, error: "Please enter a valid message." }, { status: 400 });
    }

    const email = normalizeEmail(emailRaw);
    const projectContext = buildProjectContext(body);

    const source = "contact";
    const referer = req.headers.get("referer") || undefined;
    const userAgent = req.headers.get("user-agent") || undefined;

    // NOTE: In Vercel, client IP is usually forwarded.
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      undefined;

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      // Per-recipient confirmation cap: without this, anyone can type a
      // third party's email address into this form repeatedly and make the
      // site email them over and over — each message is a spam-complaint
      // opportunity against our own sending domain, independent of whether
      // the submission itself looks like spam. No schema change needed:
      // every token has a fixed 24h expiry, so `expires_at` alone tells us
      // when it was created. Limits: 1/hour, 3/24h per address.
      const capCheck = await client.query<{ last_hour: string; last_day: string }>(
        `
        SELECT
          count(*) FILTER (WHERE expires_at > now() + interval '23 hours') AS last_hour,
          count(*) FILTER (WHERE expires_at > now()) AS last_day
        FROM app.email_verification_tokens
        WHERE email = $1
        `,
        [email]
      );
      const { last_hour, last_day } = capCheck.rows[0] ?? { last_hour: "0", last_day: "0" };
      if (Number(last_hour) >= 1 || Number(last_day) >= 3) {
        // The cap limits *email*, not data: keep this submission on the
        // address's recent lead instead of dropping it, so a customer
        // correcting their own message isn't silently lost (see
        // lib/leadRevisions.ts). No confirmation email is sent either way.
        const merged = await mergeIntoRecentLead(client, email, {
          firstName,
          lastName,
          phone,
          message,
          projectContext,
          ip: ip ?? null,
          userAgent: userAgent ?? null,
        });

        if (merged.kind === "reject") {
          await client.query("ROLLBACK");
          await logRejectedSubmission("recipient_rate_limited", body, req);
          return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE });
        }

        await client.query("COMMIT");
        if (merged.kind === "follow_up" && merged.notify.length > 0) {
          await sendFollowUpNotification(merged.lead, merged.notify);
        }
        return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE });
      }

      // Insert the lead (unverified)
      // NOTE: requires `ALTER TABLE app.leads ADD COLUMN project_context JSONB;`
      // in the target database — see docs note in this file's PR/commit.
      const leadRes = await client.query<{
        id: string;
      }>(
        `
        INSERT INTO app.leads
          (first_name, last_name, email, phone, message, verified, source, referer, ip, user_agent, project_context)
        VALUES
          ($1, $2, $3, $4, $5, FALSE, $6, $7, $8, $9, $10)
        RETURNING id
        `,
        [
          firstName || null,
          lastName || null,
          email,
          phone || null,
          message,
          source,
          referer || null,
          ip || null,
          userAgent || null,
          projectContext ? JSON.stringify(projectContext) : null,
        ]
      );

      const leadId = leadRes.rows[0]?.id;
      if (!leadId) throw new Error("Lead insert failed (no id returned).");

      // Create verification token record
      const token = generateToken();
      const tokenHash = hashToken(token);

      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h

      await client.query(
        `
        INSERT INTO app.email_verification_tokens
          (lead_id, email, token_hash, expires_at)
        VALUES
          ($1, $2, $3, $4)
        `,
        [leadId, email, tokenHash, expiresAt]
      );

      await client.query("COMMIT");

      // Send verification email
      const baseUrl = emailBaseUrl(req);
      const verifyUrl = `${baseUrl}/api/contact/verify?token=${encodeURIComponent(token)}`;

      const from = process.env.EMAIL_FROM;
      if (!from) {
        // still return ok, but log a clear error
        console.error("Missing EMAIL_FROM env var (e.g., '531 Workshop <no-reply@yourdomain.com>').");
        return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE });
      }

      if (!process.env.RESEND_API_KEY) {
        console.error("Missing RESEND_API_KEY env var.");
        return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE });
      }

      // No user-supplied data is interpolated into this email — only the
      // server-generated verifyUrl — so no escaping is needed here.
      const subject = "Confirm your request — 531 Workshop";
      const bodyHtml = `
        <h2 style="margin: 0 0 12px;">Confirm your request</h2>
        <p style="margin: 0 0 12px;">
          Thanks for reaching out to 531 Workshop. Please confirm your request by clicking the button below:
        </p>
        <p style="margin: 18px 0;">
          <a href="${verifyUrl}"
             style="display:inline-block;padding:10px 14px;border-radius:12px;background:#111;color:#fff;text-decoration:none;">
            Confirm request
          </a>
        </p>
        <p style="margin: 0 0 8px; color:#555;">
          If the button doesn’t work, copy and paste this link:
        </p>
        <p style="margin: 0; color:#555; word-break: break-all;">
          ${verifyUrl}
        </p>
        <p style="margin-top: 18px; color:#777; font-size: 12px;">
          This link expires in 24 hours. If you didn’t contact 531 Workshop, you can ignore
          this email — we won’t contact you again.
        </p>
      `;
      const bodyText = `Confirm your request

Thanks for reaching out to 531 Workshop. Please confirm your request using the link below:

${verifyUrl}

This link expires in 24 hours.

If you didn't contact 531 Workshop, you can ignore this email — we won't contact you again.
`;

      const replyTo = emailReplyTo();

      await resend.emails.send({
        from,
        to: email,
        subject,
        html: emailDocument(subject, bodyHtml),
        text: bodyText,
        ...(replyTo ? { replyTo } : {}),
      });

      return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("POST /api/contact error:", err);
    return NextResponse.json({ ok: false, error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
