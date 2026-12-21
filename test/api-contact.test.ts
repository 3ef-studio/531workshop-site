import { describe, it, expect, vi, beforeEach } from "vitest";

// ---- Mocks: no real Postgres, no real Resend, no network ----
const h = vi.hoisted(() => {
  const query = vi.fn();
  const release = vi.fn();
  const connect = vi.fn();
  const send = vi.fn();
  return { query, release, connect, send };
});

vi.mock("pg", () => ({
  // `query` is exposed directly on the Pool (used by the rejection-logging
  // path, which doesn't need a transaction) alongside `connect` (used by the
  // real lead-insert transaction) — both resolve through the same mock so
  // tests can inspect every query the route makes in one place.
  Pool: vi.fn(() => ({ connect: h.connect, query: h.query })),
}));

vi.mock("resend", () => ({
  Resend: vi.fn(() => ({ emails: { send: h.send } })),
}));

import { POST } from "@/app/api/contact/route";

/** Every accepted-looking outcome (new, honeypot, capped, merged) returns exactly this. */
const SUCCESS_MESSAGE =
  "Submitted. Please check your email to confirm. If you already received a confirmation link, it still works.";

const validBody = {
  firstName: "Jane",
  lastName: "Doe",
  email: "jane@example.com",
  phone: "",
  message: "Please quote a walnut console table about 48 inches wide.",
};

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost:3000/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.connect.mockResolvedValue({ query: h.query, release: h.release });
  h.query.mockImplementation(async (sql: string) => {
    if (/RETURNING id/i.test(sql)) return { rows: [{ id: "lead-1" }] };
    return { rows: [] };
  });
  h.send.mockResolvedValue({ data: { id: "email-1" }, error: null });
});

describe("POST /api/contact — validation", () => {
  it("rejects an invalid email before touching the database", async () => {
    const res = await post({ ...validBody, email: "nope" });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ ok: false });
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("rejects a too-short message", async () => {
    const res = await post({ ...validBody, message: "hi" });
    expect(res.status).toBe(400);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("rejects a message just under the 20-character server minimum (closes the client/server gap)", async () => {
    // 19 characters, no whitespace involved in this rejection — this is
    // purely the length check, not the shape check below.
    const res = await post({ ...validBody, message: "a".repeat(19) });
    expect(res.status).toBe(400);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("rejects a message over the 4000-character maximum", async () => {
    const res = await post({ ...validBody, message: "x".repeat(4001) });
    expect(res.status).toBe(400);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it("accepts a message exactly at the 20-character boundary with normal whitespace", async () => {
    const res = await post({ ...validBody, message: "Please build a table" }); // 20 chars
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true });
  });

  it("accepts a relatively terse but legitimate message", async () => {
    const res = await post({ ...validBody, message: "Do you build custom tables?" });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true });
  });
});

describe("POST /api/contact — spam content-shape rejection", () => {
  it("rejects the observed spam shape (a single run of characters, no whitespace) without creating a lead", async () => {
    const res = await post({ ...validBody, message: "Ab3kx91LmP02QwrT7zXa" });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ ok: false });
    expect(h.connect).not.toHaveBeenCalled(); // no app.leads transaction
    expect(h.send).not.toHaveBeenCalled();
  });

  it("logs the rejection to app.contact_rejections for manual review", async () => {
    await post({ ...validBody, message: "Ab3kx91LmP02QwrT7zXa" });

    const call = h.query.mock.calls.find((c) =>
      /INSERT INTO app\.contact_rejections/i.test(String(c[0])),
    );
    expect(call).toBeTruthy();
    const params = call?.[1] as unknown[];
    expect(params[0]).toBe("message_no_whitespace"); // reason
    expect(params[3]).toBe(validBody.email); // email preserved for follow-up
    expect(params[5]).toBe("Ab3kx91LmP02QwrT7zXa"); // message preserved verbatim
  });

  it("does NOT log a plain too-short/too-long message to app.contact_rejections (not a spam-filter rejection)", async () => {
    await post({ ...validBody, message: "hi" });
    expect(
      h.query.mock.calls.some((c) => /INSERT INTO app\.contact_rejections/i.test(String(c[0]))),
    ).toBe(false);
  });

  it("a failure while logging the rejection still returns the normal rejection response", async () => {
    h.query.mockRejectedValueOnce(new Error("db hiccup while logging"));
    const res = await post({ ...validBody, message: "Ab3kx91LmP02QwrT7zXa" });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ ok: false });
  });
});

describe("POST /api/contact — honeypot", () => {
  it("silently accepts a submission with a filled honeypot field: no lead, no token, no email", async () => {
    const res = await post({ ...validBody, referenceId: "a bot filled this in" });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ok: true,
      message: SUCCESS_MESSAGE,
    });
    expect(h.connect).not.toHaveBeenCalled(); // no app.leads transaction
    expect(h.send).not.toHaveBeenCalled();
  });

  it("logs the honeypot trigger (including its value) to app.contact_rejections for manual review", async () => {
    await post({ ...validBody, referenceId: "a bot filled this in" });

    const call = h.query.mock.calls.find((c) =>
      /INSERT INTO app\.contact_rejections/i.test(String(c[0])),
    );
    expect(call).toBeTruthy();
    const params = call?.[1] as unknown[];
    expect(params[0]).toBe("honeypot"); // reason
    expect(params[3]).toBe(validBody.email); // email preserved for follow-up
    expect(params[6]).toBe("a bot filled this in"); // honeypot_value
  });

  it("the honeypot short-circuit takes priority even when the rest of the payload is otherwise invalid", async () => {
    const res = await post({
      email: "not-an-email",
      message: "hi",
      referenceId: "x",
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true });
    expect(h.connect).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("an empty or whitespace-only honeypot value is treated as a normal, real submission", async () => {
    const res = await post({ ...validBody, referenceId: "   " });
    expect(res.status).toBe(200);
    expect(h.connect).toHaveBeenCalled();
  });

  it("a failure while logging the honeypot trigger still returns the normal silent-success response", async () => {
    h.query.mockRejectedValueOnce(new Error("db hiccup while logging"));
    const res = await post({ ...validBody, referenceId: "x" });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true });
  });
});

describe("POST /api/contact — success path (mocked DB + Resend)", () => {
  it("inserts the lead + token, commits, sends the confirmation, returns ok", async () => {
    const res = await post(validBody);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true });

    const sql = h.query.mock.calls.map((c) => String(c[0]));
    expect(sql.some((s) => /BEGIN/i.test(s))).toBe(true);
    expect(sql.some((s) => /INSERT INTO app\.leads/i.test(s))).toBe(true);
    expect(sql.some((s) => /INSERT INTO app\.email_verification_tokens/i.test(s))).toBe(true);
    expect(sql.some((s) => /COMMIT/i.test(s))).toBe(true);

    expect(h.send).toHaveBeenCalledTimes(1);
    const sent = h.send.mock.calls[0][0];
    expect(sent).toMatchObject({ to: "jane@example.com" });
    expect(h.release).toHaveBeenCalled();

    // Full HTML document + plain-text alternative, not a bare fragment.
    expect(sent.html).toContain("<!doctype html>");
    expect(sent.html).toContain("<title>");
    expect(sent.text).toBeTruthy();
    expect(sent.text).toContain("Confirm your request");
    // No EMAIL_REPLY_TO configured in the test environment — key omitted.
    expect(sent).not.toHaveProperty("replyTo");
  });

  it("normalizes the email to lowercase before storing", async () => {
    await post({ ...validBody, email: "Jane@EXAMPLE.com" });
    const leadInsert = h.query.mock.calls.find((c) =>
      /INSERT INTO app\.leads/i.test(String(c[0])),
    );
    expect(leadInsert?.[1]?.[2]).toBe("jane@example.com");
  });

  it("sets Reply-To on the confirmation email when EMAIL_REPLY_TO is configured", async () => {
    vi.stubEnv("EMAIL_REPLY_TO", "hello@531workshop.com");
    await post(validBody);
    expect(h.send.mock.calls[0][0]).toMatchObject({ replyTo: "hello@531workshop.com" });
  });
});

describe("POST /api/contact — per-recipient confirmation cap", () => {
  type StoredLead = {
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
  };

  const storedLead: StoredLead = {
    id: "lead-0",
    email: "jane@example.com",
    first_name: "Jane",
    last_name: "Doe",
    phone: null,
    message: "Please quote a walnut console table about 48 inch",
    verified: false,
    project_context: null,
    revisions: [],
    created_at: "2026-12-16T19:58:57.000Z",
  };

  /**
   * Programs the cap counts and the lead the merge path finds (and locks)
   * for the address. `lead: null` models no live token/lead being found.
   */
  function stubCap(lastHour: number, lastDay: number, lead: StoredLead | null = storedLead) {
    h.query.mockImplementation(async (sql: string) => {
      if (/FROM app\.email_verification_tokens/i.test(sql) && /FILTER/i.test(sql)) {
        return { rows: [{ last_hour: String(lastHour), last_day: String(lastDay) }] };
      }
      if (/JOIN app\.leads/i.test(sql)) return { rows: lead ? [lead] : [] };
      if (/RETURNING id/i.test(sql)) return { rows: [{ id: "lead-1" }] };
      return { rows: [] };
    });
  }

  const sqlCalls = () => h.query.mock.calls.map((c) => String(c[0]));
  const leadUpdate = () =>
    h.query.mock.calls.find((c) => /UPDATE app\.leads/i.test(String(c[0])));
  const rejectionLogged = () =>
    sqlCalls().some((s) => /INSERT INTO app\.contact_rejections/i.test(s));

  it("creates no new lead and sends no confirmation email when an address is over the 1/hour limit", async () => {
    stubCap(1, 1);
    const res = await post(validBody);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true, message: SUCCESS_MESSAGE });
    expect(sqlCalls().some((s) => /INSERT INTO app\.leads/i.test(s))).toBe(false);
    expect(sqlCalls().some((s) => /INSERT INTO app\.email_verification_tokens/i.test(s))).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("creates no new lead and sends no confirmation email at the 3-per-24-hour limit", async () => {
    stubCap(0, 3);
    await post(validBody);
    expect(sqlCalls().some((s) => /INSERT INTO app\.leads/i.test(s))).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("locks the address's most recent live lead before merging", async () => {
    stubCap(1, 1);
    await post(validBody);
    const lookup = sqlCalls().find((s) => /JOIN app\.leads/i.test(s));
    expect(lookup).toMatch(/expires_at > now\(\)/);
    expect(lookup).toMatch(/FOR UPDATE OF l/);
    expect(h.query.mock.calls.find((c) => /JOIN app\.leads/i.test(String(c[0])))?.[1]).toEqual([
      "jane@example.com",
    ]);
  });

  it("unconfirmed lead: replaces the message, keeps the old one as a revision, sends nothing, logs no rejection", async () => {
    stubCap(1, 1);
    const res = await post(validBody);
    await expect(res.json()).resolves.toEqual({ ok: true, message: SUCCESS_MESSAGE });

    const params = leadUpdate()?.[1] as unknown[];
    expect(params[0]).toBe("lead-0");
    expect(params[4]).toBe(validBody.message); // new message stored
    const revisions = JSON.parse(String(params[6]));
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({ kind: "superseded", message: storedLead.message });

    expect(sqlCalls().some((s) => /COMMIT/i.test(s))).toBe(true);
    expect(h.send).not.toHaveBeenCalled();
    expect(rejectionLogged()).toBe(false);
  });

  it("confirmed lead: stores a follow-up and emails the owner, without changing the lead's message", async () => {
    stubCap(1, 1, { ...storedLead, verified: true });
    const res = await post({ ...validBody, message: "Also, could the legs be steel instead?" });
    await expect(res.json()).resolves.toEqual({ ok: true, message: SUCCESS_MESSAGE });

    const [sql, params] = leadUpdate() as [string, unknown[]];
    expect(sql).toMatch(/SET revisions = \$2/);
    expect(sql).not.toMatch(/message/);
    expect(JSON.parse(String(params[1]))[0]).toMatchObject({
      kind: "follow_up",
      message: "Also, could the legs be steel instead?",
      notified: true,
    });

    expect(h.send).toHaveBeenCalledTimes(1);
    const sent = h.send.mock.calls[0][0];
    expect(sent).toMatchObject({ to: "owner@example.test", replyTo: "jane@example.com" });
    expect(sent.subject).toBe("Follow-up from Jane Doe — 531 Workshop");
    expect(sent.text).toContain("Also, could the legs be steel instead?");
    expect(sent.text).toContain(storedLead.message); // original shown for context
    expect(sent.text).toContain("not separately confirmed");
    expect(sent.html).toContain("<!doctype html>");
    expect(rejectionLogged()).toBe(false);
  });

  it("confirmed lead: escapes the follow-up message in the HTML email", async () => {
    stubCap(1, 1, { ...storedLead, verified: true });
    await post({ ...validBody, message: "<b>bold</b> & a follow-up question" });
    const sent = h.send.mock.calls[0][0];
    expect(sent.html).toContain("&lt;b&gt;bold&lt;/b&gt; &amp; a follow-up question");
    expect(sent.html).not.toContain("<b>bold</b>");
  });

  it("confirmed lead: no second owner email within an hour of the last follow-up notification", async () => {
    const recent = {
      kind: "follow_up",
      at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      message: "An earlier follow-up message.",
      notified: true,
      ip: null,
      userAgent: null,
    };
    stubCap(1, 1, { ...storedLead, verified: true, revisions: [recent] });
    await post({ ...validBody, message: "And one more thing about the finish." });
    expect(leadUpdate()).toBeTruthy(); // still stored
    expect(h.send).not.toHaveBeenCalled();
  });

  it("confirmed lead: a failed follow-up email still returns the normal success (the follow-up is already saved)", async () => {
    stubCap(1, 1, { ...storedLead, verified: true });
    h.send.mockRejectedValueOnce(new Error("resend unreachable"));
    const res = await post({ ...validBody, message: "Also, could the legs be steel instead?" });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true, message: SUCCESS_MESSAGE });
  });

  it("an identical resubmission (double-click) changes nothing and logs nothing", async () => {
    stubCap(1, 1, { ...storedLead, message: validBody.message });
    const res = await post(validBody);
    await expect(res.json()).resolves.toEqual({ ok: true, message: SUCCESS_MESSAGE });
    expect(leadUpdate()).toBeUndefined();
    expect(h.send).not.toHaveBeenCalled();
    expect(rejectionLogged()).toBe(false);
  });

  it("rejects and logs recipient_rate_limited once the lead has 5 revisions", async () => {
    const full = Array.from({ length: 5 }, (_, i) => ({
      kind: "superseded",
      at: new Date().toISOString(),
      message: `version ${i}`,
      ip: null,
      userAgent: null,
    }));
    stubCap(1, 1, { ...storedLead, revisions: full });
    const res = await post(validBody);
    await expect(res.json()).resolves.toEqual({ ok: true, message: SUCCESS_MESSAGE });

    expect(leadUpdate()).toBeUndefined();
    expect(sqlCalls().some((s) => /ROLLBACK/i.test(s))).toBe(true);
    const call = h.query.mock.calls.find((c) =>
      /INSERT INTO app\.contact_rejections/i.test(String(c[0])),
    );
    expect((call?.[1] as unknown[])[0]).toBe("recipient_rate_limited");
    expect(h.send).not.toHaveBeenCalled();
  });

  it("rejects and logs recipient_rate_limited when no live lead is found to merge into", async () => {
    stubCap(1, 1, null);
    await post(validBody);
    expect(leadUpdate()).toBeUndefined();
    expect(rejectionLogged()).toBe(true);
  });

  it("allows a submission when under both limits", async () => {
    stubCap(0, 2);
    const res = await post(validBody);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true, message: SUCCESS_MESSAGE });
    expect(sqlCalls().some((s) => /INSERT INTO app\.leads/i.test(s))).toBe(true);
    expect(sqlCalls().some((s) => /JOIN app\.leads/i.test(s))).toBe(false);
    expect(h.send).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/contact — project context", () => {
  function leadInsertParams() {
    const call = h.query.mock.calls.find((c) => /INSERT INTO app\.leads/i.test(String(c[0])));
    return call?.[1] as unknown[] | undefined;
  }

  it("resolves a valid Gallery slug server-side and stores derived title/category", async () => {
    const res = await post({ ...validBody, projectSlug: "live-edge-coffee-table" });
    expect(res.status).toBe(200);

    const params = leadInsertParams();
    const stored = JSON.parse(params?.[9] as string);
    expect(stored).toMatchObject({
      gallerySlug: "live-edge-coffee-table",
      galleryTitle: "Live Edge Coffee Table",
      galleryCategory: "tables",
    });
  });

  it("ignores client-supplied title/category and re-derives from the slug alone", async () => {
    // The payload type has no title/category field at all, but a direct API
    // caller could still smuggle one in the JSON body — it must be ignored.
    await post({
      ...validBody,
      projectSlug: "live-edge-coffee-table",
      projectTitle: "Totally Fake Title",
      galleryCategory: "commercial-projects",
    });

    const stored = JSON.parse(leadInsertParams()?.[9] as string);
    expect(stored.galleryTitle).toBe("Live Edge Coffee Table");
    expect(stored.galleryCategory).toBe("tables");
  });

  it("fails gracefully on an unknown/stale slug — submission still succeeds with no gallery context", async () => {
    const res = await post({ ...validBody, projectSlug: "this-project-does-not-exist" });
    expect(res.status).toBe(200);

    const params = leadInsertParams();
    expect(params?.[9]).toBeNull();
  });

  it("stores projectType, dimensions, and timeframe when valid", async () => {
    await post({
      ...validBody,
      projectType: "tables",
      dimensions: "6' long x 3' wide",
      timeframe: "3-6-months",
    });

    const stored = JSON.parse(leadInsertParams()?.[9] as string);
    expect(stored).toMatchObject({
      projectType: "tables",
      dimensions: "6' long x 3' wide",
      timeframe: "3-6-months",
    });
  });

  it("silently drops an invalid projectType/timeframe rather than rejecting the request", async () => {
    const res = await post({ ...validBody, projectType: "spaceship", timeframe: "yesterday" });
    expect(res.status).toBe(200);

    const params = leadInsertParams();
    expect(params?.[9]).toBeNull();
  });

  it("truncates an over-long dimensions value instead of rejecting the request", async () => {
    await post({ ...validBody, dimensions: "x".repeat(500) });
    const stored = JSON.parse(leadInsertParams()?.[9] as string);
    expect(stored.dimensions.length).toBe(200);
  });

  it("stores no project_context at all for a normal inquiry with no project fields", async () => {
    await post(validBody);
    const params = leadInsertParams();
    expect(params?.[9]).toBeNull();
  });
});

describe("POST /api/contact — failure behavior", () => {
  it("still returns ok:true when EMAIL_FROM is missing and does NOT call Resend (documents TECHNICAL_DEBT A4)", async () => {
    vi.stubEnv("EMAIL_FROM", "");
    const res = await post(validBody);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true });
    expect(h.send).not.toHaveBeenCalled();
  });

  it("returns 500 and rolls back when Resend throws", async () => {
    h.send.mockRejectedValueOnce(new Error("resend unreachable"));
    const res = await post(validBody);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({ ok: false });
    expect(h.query.mock.calls.map((c) => String(c[0])).some((s) => /ROLLBACK/i.test(s))).toBe(true);
  });

  it("returns 500 when the database connection fails", async () => {
    h.connect.mockRejectedValueOnce(new Error("no db"));
    const res = await post(validBody);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({ ok: false });
    expect(h.send).not.toHaveBeenCalled();
  });
});
