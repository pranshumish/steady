import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = process.env.TEST_URL || "http://localhost:3000/api";

function client() {
  let cookie = "",
    csrf = "";
  return async (
    path,
    method = "GET",
    body,
    expected = 200,
    extra = {},
  ) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        "X-CSRF-Token": csrf,
        ...extra,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await r.json();
    assert.equal(r.status, expected, JSON.stringify(value));
    if (r.headers.get("set-cookie"))
      cookie = r.headers.get("set-cookie").split(";")[0];
    if (value.csrf) csrf = value.csrf;
    return value;
  };
}

test("real database lifecycle, isolation, idempotency, and consent", async () => {
  const a = client(),
    b = client();
  await a("/health");

  // Weak password must be rejected with field-specific error details
  const weak = await a(
    "/auth/register",
    "POST",
    {
      email: randomUUID() + "@example.test",
      password: "Password123",
      displayName: "Integration test",
      timezone: "UTC",
    },
    400,
  );
  assert.ok(weak.fields?.password, JSON.stringify(weak));

  for (const c of [a, b])
    await c(
      "/auth/register",
      "POST",
      {
        email: randomUUID() + "@example.test",
        password: "maple-river-cedar-42",
        displayName: "Integration test",
        timezone: "UTC",
      },
      201,
    );

  const authEvents = await a("/auth/events");
  assert.ok(authEvents.some((e) => e.event_type === "register"));

  const task = await a(
    "/tasks",
    "POST",
    { title: "Integration task", estimated_minutes: 25 },
    201,
  );
  assert.equal((await b("/tasks")).length, 0);
  await b("/tasks/" + task.id, "PATCH", { status: "completed", version: 1 }, 404);
  await a("/tasks", "POST", { title: "No CSRF" }, 403, { "X-CSRF-Token": "" });

  const date = new Date().toISOString().slice(0, 10);
  await a("/plans", "POST", { date, taskIds: [task.id] }, 201);

  const req = { taskId: task.id, minutes: 25, requestKey: randomUUID() };
  const [one, two] = await Promise.all([
    a("/focus/start", "POST", req, 201),
    a("/focus/start", "POST", req, 201),
  ]);
  assert.equal(one.id, two.id);
  await a("/focus/start", "POST", { ...req, requestKey: randomUUID() }, 409);
  await a("/focus/" + one.id + "/pause", "POST", {});
  await a("/focus/" + one.id + "/pause", "POST", {});
  await a("/focus/" + one.id + "/resume", "POST", {});
  await a("/focus/" + one.id + "/finish", "POST", {});

  const latest = (await a("/tasks"))[0];
  await a("/tasks/" + task.id, "PATCH", {
    status: "completed",
    version: latest.version,
  });
  await a("/checkins", "POST", { focus: 2, stress: 4, energy: 3 }, 201);

  const device = await a("/devices", "POST", { label: "Integration Chrome" }, 201);
  const d = client(),
    headers = { Authorization: "Bearer " + device.token };
  const end = Date.now() - 1000;
  const event = {
    eventId: randomUUID(),
    type: "interval",
    at: new Date(end).toISOString(),
    start: new Date(end - 10000).toISOString(),
    end: new Date(end).toISOString(),
    state: "active",
    domain: "example.org",
    category: "study",
  };
  await d("/extension/events", "POST", { epoch: 0, events: [event] }, 409, headers);
  const consent = await d(
    "/extension/consent",
    "POST",
    { enabled: true },
    200,
    headers,
  );
  for (let i = 0; i < 2; i++)
    await d(
      "/extension/events",
      "POST",
      { epoch: consent.epoch, events: [event] },
      200,
      headers,
    );

  const report = await a("/reports/daily?date=" + date);
  assert.equal(report.activity.activeSeconds, 10);
  assert.equal(report.completedTasks, 1);
  assert.equal(report.plan.completed, 1);
  assert.equal(report.consentEpochDrift, 0);

  await a("/activity", "DELETE");
  await d(
    "/extension/events",
    "POST",
    { epoch: consent.epoch, events: [event] },
    409,
    headers,
  );
  assert.equal(
    (await a("/reports/daily?date=" + date)).activity.activeSeconds,
    0,
  );

  await a("/devices/" + device.id + "/revoke", "POST", {});
  await d("/extension/status", "GET", undefined, 401, headers);

  // Full account erasure lifecycle (verified against account b)
  await b(
    "/account",
    "DELETE",
    { password: "maple-river-cedar-42", confirmation: "DELETE" },
    200,
  );
  await b("/me", "GET", undefined, 401);
  await a("/account", "DELETE", {
    password: "maple-river-cedar-42", confirmation: "DELETE",
  });
});
