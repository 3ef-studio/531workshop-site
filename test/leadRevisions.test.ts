import { describe, it, expect } from "vitest";
import {
  FOLLOW_UP_NOTIFY_INTERVAL_MS,
  MAX_REVISIONS,
  parseRevisions,
  planMerge,
  type LeadRevision,
  type MergeSubmission,
  type MergeTarget,
} from "@/lib/leadRevisions";

const NOW = new Date("2026-12-16T20:01:17.000Z");

const pending: MergeTarget = {
  firstName: "Katie",
  lastName: "Schmitt",
  phone: "18152899061",
  message: "I was wondering if you would be able to build a shadowbox. I left a messa",
  verified: false,
  projectContext: { projectType: "other" },
  revisions: [],
};

const correction: MergeSubmission = {
  firstName: "Katie",
  lastName: "Schmitt",
  phone: "18152899061",
  message: "I was wondering if you would be able to build a shadowbox. I left a message yesterday.",
  projectContext: { projectType: "other" },
  ip: "203.0.113.7",
  userAgent: "test-agent",
};

function followUp(at: Date, notified: boolean, message = "An earlier follow-up message."): LeadRevision {
  return { kind: "follow_up", at: at.toISOString(), message, notified, ip: null, userAgent: null };
}

describe("planMerge — lead not yet confirmed", () => {
  it("replaces the message and keeps the previous one as a superseded revision (the Katie case)", () => {
    const plan = planMerge(pending, correction, NOW);
    expect(plan.kind).toBe("supersede");
    if (plan.kind !== "supersede") return;

    expect(plan.fields.message).toBe(correction.message);
    expect(plan.revisions).toEqual([
      {
        kind: "superseded",
        at: NOW.toISOString(),
        message: pending.message,
        ip: "203.0.113.7",
        userAgent: "test-agent",
      },
    ]);
  });

  it("never blanks a stored field with an empty resubmitted one", () => {
    const plan = planMerge(pending, { ...correction, phone: "", lastName: "", projectContext: null }, NOW);
    if (plan.kind !== "supersede") throw new Error(plan.kind);
    expect(plan.fields.phone).toBe("18152899061");
    expect(plan.fields.lastName).toBe("Schmitt");
    expect(plan.fields.projectContext).toEqual({ projectType: "other" });
    expect(plan.revisions[0].previous).toBeUndefined();
  });

  it("records the previous values of other fields that changed", () => {
    const plan = planMerge(pending, { ...correction, phone: "8155550100" }, NOW);
    if (plan.kind !== "supersede") throw new Error(plan.kind);
    expect(plan.fields.phone).toBe("8155550100");
    expect(plan.revisions[0].previous).toEqual({ phone: "18152899061" });
  });

  it("updates a field-only change even when the message is identical", () => {
    const plan = planMerge(pending, { ...correction, message: pending.message, phone: "8155550100" }, NOW);
    expect(plan.kind).toBe("supersede");
  });

  it("treats an identical resubmission (double-submit) as a no-op", () => {
    expect(planMerge(pending, { ...correction, message: pending.message }, NOW)).toEqual({
      kind: "duplicate",
    });
  });

  it(`rejects once the lead already has ${MAX_REVISIONS} revisions`, () => {
    const full = Array.from({ length: MAX_REVISIONS }, (_, i) => ({
      kind: "superseded" as const,
      at: NOW.toISOString(),
      message: `version ${i}`,
      ip: null,
      userAgent: null,
    }));
    expect(planMerge({ ...pending, revisions: full }, correction, NOW)).toEqual({ kind: "reject" });
    expect(planMerge({ ...pending, revisions: full.slice(1) }, correction, NOW).kind).toBe("supersede");
  });
});

describe("planMerge — lead already confirmed", () => {
  const confirmed: MergeTarget = { ...pending, message: correction.message, verified: true };
  const extra: MergeSubmission = { ...correction, message: "Also, the flag case should be oak if possible." };

  it("stores a follow-up without touching the lead's message, and notifies", () => {
    const plan = planMerge(confirmed, extra, NOW);
    expect(plan.kind).toBe("follow_up");
    if (plan.kind !== "follow_up") return;
    expect(plan.revisions).toHaveLength(1);
    expect(plan.revisions[0]).toMatchObject({ kind: "follow_up", message: extra.message, notified: true });
    expect(plan.notify.map((r) => r.message)).toEqual([extra.message]);
    expect("fields" in plan).toBe(false);
  });

  it("holds back the notification within an hour of the last one, but still stores the follow-up", () => {
    const recent = followUp(new Date(NOW.getTime() - FOLLOW_UP_NOTIFY_INTERVAL_MS + 60_000), true);
    const plan = planMerge({ ...confirmed, revisions: [recent] }, extra, NOW);
    if (plan.kind !== "follow_up") throw new Error(plan.kind);
    expect(plan.notify).toEqual([]);
    expect(plan.revisions[1]).toMatchObject({ message: extra.message, notified: false });
  });

  it("sends held-back follow-ups along with the next one once the hour has passed, and marks them sent", () => {
    const old = followUp(new Date(NOW.getTime() - 2 * FOLLOW_UP_NOTIFY_INTERVAL_MS), true, "first");
    const held = followUp(new Date(NOW.getTime() - FOLLOW_UP_NOTIFY_INTERVAL_MS - 60_000), false, "second");
    const plan = planMerge({ ...confirmed, revisions: [old, held] }, extra, NOW);
    if (plan.kind !== "follow_up") throw new Error(plan.kind);
    expect(plan.notify.map((r) => r.message)).toEqual(["second", extra.message]);
    expect(plan.revisions.every((r) => r.notified)).toBe(true);
  });

  it("treats a resubmission of the confirmed message, or of the last follow-up, as a no-op", () => {
    expect(planMerge(confirmed, { ...extra, message: confirmed.message }, NOW).kind).toBe("duplicate");
    const last = followUp(NOW, true, extra.message);
    expect(planMerge({ ...confirmed, revisions: [last] }, extra, NOW).kind).toBe("duplicate");
  });

  it(`rejects once the lead already has ${MAX_REVISIONS} revisions`, () => {
    const full = Array.from({ length: MAX_REVISIONS }, (_, i) => followUp(NOW, true, `fu ${i}`));
    expect(planMerge({ ...confirmed, revisions: full }, extra, NOW)).toEqual({ kind: "reject" });
  });
});

describe("parseRevisions", () => {
  it("keeps well-formed revisions and drops anything else", () => {
    const good = followUp(NOW, true);
    expect(parseRevisions([good, null, "x", { kind: "other", at: "a", message: "m" }, { kind: "follow_up" }])).toEqual([good]);
  });

  it("returns an empty list for a non-array value", () => {
    expect(parseRevisions(null)).toEqual([]);
    expect(parseRevisions({})).toEqual([]);
  });
});
