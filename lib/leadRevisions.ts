// lib/leadRevisions.ts
//
// Merging a capped resubmission into the address's recent lead, instead of
// dropping it. Background: the per-recipient confirmation cap in
// app/api/contact/route.ts (1/hour, 3/24h) exists to stop the form being used
// to flood a third party's inbox. It limits *email*, but it used to also
// discard the *data*, so a genuine customer correcting their own message
// within the hour lost the correction (Katie Schmitt, 2026-12-16; see
// docs/DECISIONS.md). Now the cap still blocks the email, and the submission
// is kept on the existing lead:
//
//  - lead not yet confirmed → the new message/fields replace the old ones and
//    the previous values are kept as a "superseded" revision. No email; the
//    confirmation link already sent still works and the internal notification
//    sent on confirm carries the latest message (earlier versions shown below).
//  - lead already confirmed → the new message is stored as a "follow_up"
//    revision and the owner gets a short follow-up notification, at most one
//    per lead per FOLLOW_UP_NOTIFY_INTERVAL_MS (any follow-ups held back by
//    that limit go out with the next one).
//  - more than MAX_REVISIONS on one lead → rejected and logged, as before.
//
// Pure logic only (no DB, no email) so it can be unit-tested directly; the
// route does the locking, the UPDATE and the send.

export const MAX_REVISIONS = 5;
export const FOLLOW_UP_NOTIFY_INTERVAL_MS = 60 * 60 * 1000;

export type LeadRevision = {
  kind: "superseded" | "follow_up";
  /** ISO timestamp of the submission that created this revision. */
  at: string;
  /**
   * superseded: the message that was replaced.
   * follow_up: the follow-up message itself (the lead's own message is unchanged).
   */
  message: string;
  /** superseded only: previous values of any other fields that changed. */
  previous?: {
    firstName?: string | null;
    lastName?: string | null;
    phone?: string | null;
    projectContext?: Record<string, string> | null;
  };
  /** follow_up only: whether the owner has been emailed about it. */
  notified?: boolean;
  ip: string | null;
  userAgent: string | null;
};

/** The lead as stored, locked by the route before planning. */
export type MergeTarget = {
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  message: string;
  verified: boolean;
  projectContext: Record<string, string> | null;
  revisions: LeadRevision[];
};

/** The new, already-validated submission. */
export type MergeSubmission = {
  firstName: string;
  lastName: string;
  phone: string;
  message: string;
  projectContext: Record<string, string> | null;
  ip: string | null;
  userAgent: string | null;
};

export type MergePlan =
  /** Too many revisions on this lead: reject and log, as the cap always did. */
  | { kind: "reject" }
  /** Identical to what's already stored (a double-submit): nothing to do. */
  | { kind: "duplicate" }
  | {
      kind: "supersede";
      fields: {
        firstName: string | null;
        lastName: string | null;
        phone: string | null;
        message: string;
        projectContext: Record<string, string> | null;
      };
      revisions: LeadRevision[];
    }
  | {
      kind: "follow_up";
      revisions: LeadRevision[];
      /** Follow-ups to email the owner about now; empty when held back by the interval. */
      notify: LeadRevision[];
    };

/**
 * Defensive read of the stored `revisions` JSONB: anything that isn't a
 * well-formed revision is dropped rather than trusted.
 */
export function parseRevisions(raw: unknown): LeadRevision[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is LeadRevision =>
      Boolean(r) &&
      typeof r === "object" &&
      (r.kind === "superseded" || r.kind === "follow_up") &&
      typeof r.at === "string" &&
      typeof r.message === "string",
  );
}

function sameContext(
  a: Record<string, string> | null,
  b: Record<string, string> | null,
): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** An empty new value keeps the stored one: a resubmission never blanks a field. */
function keep(next: string, prev: string | null): string | null {
  return next ? next : prev;
}

export function planMerge(lead: MergeTarget, sub: MergeSubmission, now: Date): MergePlan {
  const at = now.toISOString();

  if (!lead.verified) {
    const fields = {
      firstName: keep(sub.firstName, lead.firstName),
      lastName: keep(sub.lastName, lead.lastName),
      phone: keep(sub.phone, lead.phone),
      message: sub.message,
      projectContext: sub.projectContext ?? lead.projectContext,
    };

    const previous: NonNullable<LeadRevision["previous"]> = {};
    if (fields.firstName !== lead.firstName) previous.firstName = lead.firstName;
    if (fields.lastName !== lead.lastName) previous.lastName = lead.lastName;
    if (fields.phone !== lead.phone) previous.phone = lead.phone;
    if (!sameContext(fields.projectContext, lead.projectContext)) {
      previous.projectContext = lead.projectContext;
    }

    if (fields.message === lead.message && Object.keys(previous).length === 0) {
      return { kind: "duplicate" };
    }
    if (lead.revisions.length >= MAX_REVISIONS) return { kind: "reject" };

    const revision: LeadRevision = {
      kind: "superseded",
      at,
      message: lead.message,
      ...(Object.keys(previous).length > 0 ? { previous } : {}),
      ip: sub.ip,
      userAgent: sub.userAgent,
    };
    return { kind: "supersede", fields, revisions: [...lead.revisions, revision] };
  }

  // Already confirmed: the owner has been notified about lead.message.
  const followUps = lead.revisions.filter((r) => r.kind === "follow_up");
  const lastFollowUp = followUps[followUps.length - 1];
  if (sub.message === lead.message || sub.message === lastFollowUp?.message) {
    return { kind: "duplicate" };
  }
  if (lead.revisions.length >= MAX_REVISIONS) return { kind: "reject" };

  const lastNotifiedAt = followUps
    .filter((r) => r.notified)
    .reduce<number>((max, r) => Math.max(max, Date.parse(r.at) || 0), 0);
  const mayNotify = now.getTime() - lastNotifiedAt >= FOLLOW_UP_NOTIFY_INTERVAL_MS;

  const revision: LeadRevision = {
    kind: "follow_up",
    at,
    message: sub.message,
    notified: mayNotify,
    ip: sub.ip,
    userAgent: sub.userAgent,
  };

  if (!mayNotify) {
    return { kind: "follow_up", revisions: [...lead.revisions, revision], notify: [] };
  }

  // Include any follow-ups an earlier interval held back, and mark them sent.
  const revisions = lead.revisions.map((r) =>
    r.kind === "follow_up" && !r.notified ? { ...r, notified: true } : r,
  );
  const heldBack = lead.revisions.filter((r) => r.kind === "follow_up" && !r.notified);
  return {
    kind: "follow_up",
    revisions: [...revisions, revision],
    notify: [...heldBack, revision],
  };
}
