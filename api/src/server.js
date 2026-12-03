import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { z, ZodError } from "zod";
import { DateTime } from "luxon";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import {
  pool,
  client,
  events,
  journal,
  initialize,
  transaction,
  taskEvent,
  processOutbox,
} from "./db.js";
import {
  passwordHash,
  passwordMatches,
  token,
  hashToken,
  safeEqual,
} from "./security.js";
import {
  dayWindow,
  activityReport,
  unionSeconds,
  workflowMetrics,
} from "./metrics.js";
import { eraseAccount } from "./erasure.js";
import { creditObservations } from "./verification.js";
import { buildActivityDoc } from "./ingest.js";
import { analyzeBehavior } from "./ml.js";
import { CATEGORIES } from "./mongo-schema.js";
import { passwordIssues, LOCKOUT, PASSWORD_MAX } from "./validation.js";
const app = express(),
  origin = process.env.APP_ORIGIN || "http://localhost:3000";
const fail = (status, message, fields) =>
  Object.assign(new Error(message), { status, ...(fields ? { fields } : {}) });
const uuid = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");
const text = z
  .string()
  .trim()
  .min(1, "This field is required")
  .max(160, "Use 160 characters or fewer");
const zone = z
  .string()
  .refine((v) => DateTime.now().setZone(v).isValid, "Invalid time zone");
function parseDayWindow(day, tz) {
  try {
    return dayWindow(day, tz);
  } catch {
    throw fail(400, "Enter a valid calendar date", {
      date: "Enter a valid calendar date",
    });
  }
}
app.disable("x-powered-by");
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        "script-src": ["'self'"],
        "style-src": ["'self'", "'unsafe-inline'"],
        "img-src": ["'self'", "data:"],
        "connect-src": ["'self'"],
        "frame-ancestors": ["'none'"],
        "base-uri": ["'self'"],
        "form-action": ["'self'"],
        "upgrade-insecure-requests": null,
      },
    },
    frameguard: { action: "deny" },
    referrerPolicy: { policy: "no-referrer" },
    strictTransportSecurity: false,
  }),
);
app.use(express.json({ limit: "256kb" }));
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  const o = req.headers.origin;
  if (o && o !== origin) {
    if (
      /^chrome-extension:\/\/[a-p]{32}$/.test(o) &&
      req.path.startsWith("/extension/")
    ) {
      res.set("Access-Control-Allow-Origin", o);
      res.set("Vary", "Origin");
      res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
      res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      if (req.method === "OPTIONS") return res.sendStatus(204);
    } else return next(fail(403, "Origin not allowed"));
  }
  next();
});
app.use(
  "/api",
  rateLimit({
    windowMs: 60000,
    limit: 240,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  }),
);
app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    await client.db("steady").command({ ping: 1 });
    res.json({ status: "ok", postgres: "connected", mongo: "connected" });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});
const authLimit = rateLimit({
  windowMs: 15 * 60000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const email = z
  .email("Enter a valid email address")
  .max(254, "Use 254 characters or fewer")
  .transform((v) => v.toLowerCase());
// Sign-in accepts any existing password; the strength policy applies only when
// a password is created, so older accounts are never locked out by new rules.
const loginBody = z
  .object({
    email,
    password: z
      .string({ error: "Enter your password" })
      .min(1, "Enter your password")
      .max(PASSWORD_MAX, "Password is too long"),
  })
  .strict();
const registerBody = z
  .object({
    email,
    password: z
      .string({ error: "Choose a password" })
      .max(PASSWORD_MAX, `Use ${PASSWORD_MAX} characters or fewer`),
    displayName: text,
    timezone: zone.optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    for (const message of passwordIssues(b.password, {
      email: b.email,
      displayName: b.displayName,
    }))
      ctx.addIssue({ code: "custom", path: ["password"], message });
  });
const logAuth = (userId, addr, type) =>
  pool.query(
    "INSERT INTO auth_events(user_id,email,event_type) VALUES($1,$2,$3)",
    [userId, addr, type],
  );
/** Failed sign-ins for this address since its last success, inside the window. */
async function recentFailures(addr) {
  const {
    rows: [r],
  } = await pool.query(
    `SELECT count(*)::int AS n FROM auth_events
     WHERE email=$1 AND event_type='login_failure'
       AND occurred_at>now()-make_interval(mins=>$2::int)
       AND occurred_at>COALESCE((SELECT max(occurred_at) FROM auth_events WHERE email=$1 AND event_type='login_success'),'-infinity')`,
    [addr, LOCKOUT.windowMinutes],
  );
  return r.n;
}
/** Per-account throttle, applied identically to unknown addresses (no enumeration). */
async function assertNotLocked(addr) {
  if ((await recentFailures(addr)) >= LOCKOUT.maxFailures) {
    await logAuth(null, addr, "login_locked");
    throw fail(
      429,
      `Too many failed attempts. Try again in about ${LOCKOUT.windowMinutes} minutes.`,
    );
  }
}
async function setSession(res, user) {
  const t = token(),
    csrf = token();
  await pool.query(
    "INSERT INTO auth_sessions(user_id,token_hash,csrf_token,expires_at) VALUES($1,$2,$3,now()+interval '7 days')",
    [user.id, hashToken(t), csrf],
  );
  res.cookie("steady_session", t, {
    httpOnly: true,
    sameSite: "strict",
    secure: origin.startsWith("https:"),
    maxAge: 7 * 86400000,
    path: "/",
  });
  return csrf;
}
app.post("/api/auth/register", authLimit, async (req, res) => {
  const b = registerBody.parse(req.body);
  const hash = await passwordHash(b.password);
  const u = await transaction(b.email, async (c) => {
    const {
      rows: [u],
    } = await c.query(
      "INSERT INTO users(email,password_hash,display_name,timezone) VALUES($1,$2,$3,$4) RETURNING id,email,display_name,timezone",
      [b.email, hash, b.displayName, b.timezone || "UTC"],
    );
    await c.query("INSERT INTO user_preferences(user_id) VALUES($1)", [u.id]);
    await c.query(
      "INSERT INTO auth_events(user_id,email,event_type) VALUES($1,$2,'register')",
      [u.id, u.email],
    );
    return u;
  });
  res.status(201).json({ user: u, csrf: await setSession(res, u) });
});
const dummy = await passwordHash(token());
app.post("/api/auth/login", authLimit, async (req, res) => {
  const b = loginBody.parse(req.body);
  await assertNotLocked(b.email);
  const {
    rows: [u],
  } = await pool.query("SELECT * FROM users WHERE email=$1", [b.email]);
  const ok = await passwordMatches(b.password, u?.password_hash || dummy);
  if (!u || !ok) {
    await logAuth(u?.id ?? null, b.email, "login_failure");
    throw fail(401, "Email or password is incorrect");
  }
  await logAuth(u.id, u.email, "login_success");
  const { password_hash, ...safe } = u;
  res.json({ user: safe, csrf: await setSession(res, u) });
});
async function auth(req, res, next) {
  try {
    const cookie = (req.headers.cookie || "")
      .split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith("steady_session="))
      ?.slice(15);
    if (!cookie) throw fail(401, "Please log in");
    const {
      rows: [a],
    } = await pool.query(
      "SELECT s.id AS auth_id,s.csrf_token,u.id,u.email,u.display_name,u.timezone FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()",
      [hashToken(cookie)],
    );
    if (!a) throw fail(401, "Session expired; please log in");
    req.user = a;
    if (
      !["GET", "HEAD"].includes(req.method) &&
      !safeEqual(String(req.headers["x-csrf-token"] || ""), a.csrf_token)
    )
      throw fail(403, "Invalid request token");
    next();
  } catch (e) {
    next(e);
  }
}
app.get("/api/me", auth, async (req, res) => {
  const {
    rows: [preferences],
  } = await pool.query("SELECT * FROM user_preferences WHERE user_id=$1", [
    req.user.id,
  ]);
  res.json({ user: req.user, csrf: req.user.csrf_token, preferences });
});
app.post("/api/auth/logout", auth, async (req, res) => {
  await logAuth(req.user.id, req.user.email, "logout");
  await pool.query("DELETE FROM auth_sessions WHERE id=$1", [req.user.auth_id]);
  res.clearCookie("steady_session", { path: "/" });
  res.json({ ok: true });
});
app.get("/api/auth/events", auth, async (req, res) =>
  res.json(
    (
      await pool.query(
        "SELECT id,event_type,occurred_at FROM auth_events WHERE user_id=$1 ORDER BY occurred_at DESC LIMIT 20",
        [req.user.id],
      )
    ).rows,
  ),
);
app.delete("/api/account", auth, authLimit, async (req, res) => {
  const b = z
    .object({
      password: z
        .string({ error: "Enter your password" })
        .min(1, "Enter your password")
        .max(PASSWORD_MAX, "Password is too long"),
      confirmation: z.literal("DELETE", {
        error: "Type DELETE to confirm",
      }),
    })
    .strict()
    .parse(req.body);
  const {
    rows: [u],
  } = await pool.query("SELECT password_hash FROM users WHERE id=$1", [
    req.user.id,
  ]);
  if (!u || !(await passwordMatches(b.password, u.password_hash))) {
    throw fail(401, "Password is incorrect", {
      password: "Password is incorrect",
    });
  }
  const deleted = await transaction(req.user.id, async (c) => {
    const counts = await eraseAccount(c, req.user);
    counts.mongo_activity_events = (
      await events.deleteMany({ userId: req.user.id })
    ).deletedCount;
    if (journal) {
      counts.mongo_task_event_mirror = (
        await journal.deleteMany({ userId: req.user.id })
      ).deletedCount;
    }
    return counts;
  });
  res.clearCookie("steady_session", { path: "/" });
  res.json({ ok: true, deleted });
});
const bannedDomainsSchema = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .max(253)
      .regex(
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
        "Enter domain names such as youtube.com, without paths",
      )
      .refine(
        (d) => !["localhost", "127.0.0.1"].includes(d),
        "Local workspace host cannot be banned",
      ),
  )
  .max(100)
  .transform((ds) => [...new Set(ds)].sort());
app.patch("/api/preferences", auth, async (req, res) => {
  const b = z
    .object({
      quiet_mode: z.boolean().optional(),
      reduced_motion: z.boolean().optional(),
      banned_domains: bannedDomainsSchema.optional(),
    })
    .strict()
    .refine(
      (data) => Object.keys(data).length > 0,
      "No preference fields provided",
    )
    .parse(req.body);
  const {
    rows: [updated],
  } = await pool.query(
    `UPDATE user_preferences
     SET quiet_mode=COALESCE($2, quiet_mode),
         reduced_motion=COALESCE($3, reduced_motion),
         banned_domains=COALESCE($4, banned_domains)
     WHERE user_id=$1
     RETURNING quiet_mode, reduced_motion, banned_domains`,
    [
      req.user.id,
      b.quiet_mode ?? null,
      b.reduced_motion ?? null,
      b.banned_domains ?? null,
    ],
  );
  res.json(updated);
});
app.get("/api/projects", auth, async (req, res) =>
  res.json(
    (
      await pool.query(
        "SELECT * FROM projects WHERE user_id=$1 ORDER BY created_at",
        [req.user.id],
      )
    ).rows,
  ),
);
app.post("/api/projects", auth, async (req, res) => {
  const b = z.object({ name: text }).strict().parse(req.body);
  res
    .status(201)
    .json(
      (
        await pool.query(
          "INSERT INTO projects(user_id,name) VALUES($1,$2) RETURNING *",
          [req.user.id, b.name],
        )
      ).rows[0],
    );
});
const requiredDomains = z.array(z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "Enter domain names such as leetcode.com, without paths"))
  .max(20).transform(ds => [...new Set(ds)].sort());
const taskBody = z
  .object({
    title: text,
    required_domains: requiredDomains.optional(),
    project_id: uuid.nullable().optional(),
    parent_task_id: uuid.nullable().optional(),
    estimated_minutes: z.number().int().min(1).max(480).nullable().optional(),
    due_at: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict();
app.get("/api/tasks", auth, async (req, res) =>
  res.json(
    (
      await pool.query(
        `SELECT t.*, p.name AS project_name, v.latest_note AS resume_note,
                v.actual_seconds, v.initiation_latency_seconds, v.subtask_count, v.segment_count,
                ROUND(COALESCE((SELECT SUM(f.verified_seconds) FROM focus_sessions f WHERE f.task_id=t.id),0)::numeric,3)::float AS verified_seconds,
                EXISTS(SELECT 1 FROM focus_sessions f WHERE f.task_id=t.id) AS rules_locked
         FROM tasks t
         JOIN v_task_continuity v ON v.task_id=t.id AND v.user_id=t.user_id
         LEFT JOIN projects p ON p.id=t.project_id
         WHERE t.user_id=$1 ORDER BY t.created_at`,
        [req.user.id],
      )
    ).rows,
  ),
);
app.post("/api/tasks", auth, async (req, res) => {
  const b = taskBody.parse(req.body);
  if (b.required_domains?.length && !b.estimated_minutes)
    throw fail(400, "Set target minutes for a domain-verified task", { estimated_minutes: "Required when domains are specified" });
  const t = await transaction(req.user.id, async (c) => {
    if (b.parent_task_id) {
      const {
        rows: [p],
      } = await c.query("SELECT * FROM tasks WHERE user_id=$1 AND id=$2", [
        req.user.id,
        b.parent_task_id,
      ]);
      if (!p) throw fail(404, "Parent task not found");
      if (p.parent_task_id)
        throw fail(400, "This core project supports one level of subtasks");
      if (["completed", "abandoned"].includes(p.status))
        throw fail(409, "Reopen the parent before adding steps");
    }
    const {
      rows: [t],
    } = await c.query(
      "INSERT INTO tasks(user_id,title,project_id,parent_task_id,estimated_minutes,due_at,required_domains) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [
        req.user.id,
        b.title,
        b.project_id || null,
        b.parent_task_id || null,
        b.estimated_minutes || null,
        b.due_at || null,
        b.required_domains || [],
      ],
    );
    await taskEvent(c, req.user.id, t.id, "created", null, t.status);
    return t;
  });
  res.status(201).json(t);
});
app.patch("/api/tasks/:id", auth, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const b = z
    .object({
      title: text.optional(),
      required_domains: requiredDomains.optional(),
      estimated_minutes: z.number().int().min(1).max(480).nullable().optional(),
      due_at: z.iso.datetime({ offset: true }).nullable().optional(),
      status: z
        .enum(["planned", "in_progress", "postponed", "completed", "abandoned"])
        .optional(),
      version: z.number().int().min(1),
    })
    .strict()
    .parse(req.body);
  const t = await transaction(req.user.id, async (c) => {
    const {
      rows: [t],
    } = await c.query(
      "SELECT * FROM tasks WHERE user_id=$1 AND id=$2 FOR UPDATE",
      [req.user.id, id],
    );
    if (!t) throw fail(404, "Task not found");
    if (t.version !== b.version)
      throw fail(409, "Task changed. Refresh and retry.");
    const domains = b.required_domains ?? t.required_domains;
    const minutes = b.estimated_minutes === undefined ? t.estimated_minutes : b.estimated_minutes;
    if (domains.length && !minutes)
      throw fail(400, "Set target minutes for a domain-verified task", { estimated_minutes: "Required when domains are specified" });
    if (JSON.stringify(domains) !== JSON.stringify(t.required_domains) ||
        ((domains.length || t.required_domains.length) && minutes !== t.estimated_minutes)) {
      const started = await c.query("SELECT id FROM focus_sessions WHERE user_id=$1 AND task_id=$2 LIMIT 1", [req.user.id, id]);
      if (started.rowCount) throw fail(409, "Time goals and required domains are locked after the first session. Create a new task for a different goal.");
    }
    if (b.status === "completed" && domains.length) {
      const { rows: [progress] } = await c.query("SELECT ROUND(COALESCE(SUM(verified_seconds),0)::numeric,3)::float AS seconds FROM focus_sessions WHERE user_id=$1 AND task_id=$2", [req.user.id, id]);
      if (progress.seconds < minutes * 60)
        throw fail(409, `This task needs ${Math.ceil(minutes * 60 - progress.seconds)} more seconds of verified activity on its required domains.`);
    }
    if (b.status && b.status !== t.status) {
      const active = await c.query(
        "SELECT id FROM focus_sessions WHERE user_id=$1 AND task_id=$2 AND status!='finished'",
        [req.user.id, id],
      );
      if (active.rowCount)
        throw fail(
          409,
          "Finish this task’s focus session before changing its status",
        );
      if (b.status === "completed") {
        const children = await c.query(
          "SELECT id FROM tasks WHERE user_id=$1 AND parent_task_id=$2 AND status NOT IN('completed','abandoned')",
          [req.user.id, id],
        );
        if (children.rowCount)
          throw fail(409, "Complete or abandon the remaining subtasks first");
      }
      await taskEvent(c, req.user.id, id, "status_changed", t.status, b.status);
    }
    return (
      await c.query(
        "UPDATE tasks SET title=$3,estimated_minutes=$4,status=$5,due_at=$6,required_domains=$7,completed_at=CASE WHEN $5='completed' THEN COALESCE(completed_at,now()) ELSE NULL END,version=version+1 WHERE user_id=$1 AND id=$2 RETURNING *",
        [
          req.user.id,
          id,
          b.title ?? t.title,
          b.estimated_minutes === undefined
            ? t.estimated_minutes
            : b.estimated_minutes,
          b.status ?? t.status,
          b.due_at === undefined ? t.due_at : b.due_at,
          domains,
        ],
      )
    ).rows[0];
  });
  res.json(t);
});
app.get("/api/tasks/:id/history", auth, async (req, res) => {
  uuid.parse(req.params.id);
  res.json(
    (
      await pool.query(
        `SELECT id,user_id,task_id,event_type,old_status,new_status,NULL::text AS note,occurred_at FROM task_events WHERE user_id=$1 AND task_id=$2
         UNION ALL
         SELECT id,user_id,task_id,'checkpoint_saved' AS event_type,NULL::text AS old_status,NULL::text AS new_status,resume_note AS note,created_at AS occurred_at FROM task_checkpoints WHERE user_id=$1 AND task_id=$2
         ORDER BY occurred_at DESC`,
        [req.user.id, req.params.id],
      )
    ).rows,
  );
});
app.post("/api/tasks/:id/checkpoints", auth, async (req, res) => {
  uuid.parse(req.params.id);
  const b = z
    .object({ note: z.string().trim().min(1).max(2000) })
    .strict()
    .parse(req.body);
  res
    .status(201)
    .json(
      (
        await pool.query(
          "INSERT INTO task_checkpoints(user_id,task_id,resume_note) VALUES($1,$2,$3) RETURNING *",
          [req.user.id, req.params.id, b.note],
        )
      ).rows[0],
    );
});
function buildStarterSteps(title, requiredDomains = [], estimatedMinutes = null) {
  const clean = String(title || "").trim().replace(/\s+/g, " ");
  const clip = (prefix, max = 160) => {
    const budget = max - prefix.length;
    if (clean.length <= budget) return prefix + clean;
    return prefix + clean.slice(0, Math.max(1, budget - 1)).trimEnd() + "…";
  };
  const codingRe =
    /\b(code|implement|bug|fix|build|leetcode|algorithm|api|sql|script|debug|query|btree|b-tree|graph)\b/i;
  const readingRe =
    /\b(read|write|essay|paper|report|draft|notes|chapter|review|study|slides|outline|summarize)\b/i;
  const codingDomain = (requiredDomains || []).some((d) =>
    /(?:^|\.)(leetcode\.com|github\.com|gitlab\.com|stackoverflow\.com|developer\.mozilla\.org|postgresql\.org|mongodb\.com)$/.test(
      d,
    ),
  );
  let titles;
  if (codingRe.test(clean) || codingDomain) {
    titles = [
      clip("Open editor & review spec: "),
      clip("Implement & test core logic: "),
      "Check edge cases & save next-step note",
    ];
  } else if (readingRe.test(clean)) {
    titles = [
      clip("Skim headings & outline: "),
      clip("Complete first focused pass: "),
      "Quick review & save resume note",
    ];
  } else {
    titles = [
      "Open materials & pick the first tiny action",
      clip("Finish the main step: "),
      "Review progress & save your place",
    ];
  }
  let minsList = [null, null, null];
  const est = Number(estimatedMinutes);
  if (Number.isInteger(est) && est >= 3) {
    const m1 = Math.max(1, Math.round(est * 0.2));
    const m2 = Math.max(1, Math.round(est * 0.55));
    const m3 = Math.max(1, est - m1 - m2);
    minsList = [m1, m2, m3];
  }
  return titles.map((t, idx) => ({
    title: t.slice(0, 160),
    estimated_minutes: minsList[idx],
  }));
}
app.post("/api/tasks/:id/breakdown", auth, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const out = await transaction(req.user.id, async (c) => {
    const {
      rows: [parent],
    } = await c.query("SELECT * FROM tasks WHERE user_id=$1 AND id=$2 FOR UPDATE", [
      req.user.id,
      id,
    ]);
    if (!parent) throw fail(404, "Task not found");
    if (parent.parent_task_id)
      throw fail(400, "Subtasks cannot be broken down further");
    if (["completed", "abandoned"].includes(parent.status))
      throw fail(409, "Reopen the task before breaking it into steps");
    const {
      rows: [{ existing }],
    } = await c.query(
      "SELECT count(*)::int AS existing FROM tasks WHERE user_id=$1 AND parent_task_id=$2",
      [req.user.id, id],
    );
    if (existing >= 3) throw fail(409, "This task already has starter steps");
    const steps = buildStarterSteps(
      parent.title,
      parent.required_domains,
      parent.estimated_minutes,
    ).slice(0, 3 - existing);
    const subtasks = [];
    for (const s of steps) {
      const {
        rows: [child],
      } = await c.query(
        "INSERT INTO tasks(user_id,title,project_id,parent_task_id,estimated_minutes,required_domains) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
        [req.user.id, s.title, parent.project_id, parent.id, s.estimated_minutes, []],
      );
      await taskEvent(c, req.user.id, child.id, "created", null, child.status);
      subtasks.push(child);
    }
    return { parentId: id, subtasks };
  });
  res.status(201).json(out);
});
app.get("/api/plans", auth, async (req, res) => {
  date.parse(req.query.date);
  const { rows } = await pool.query(
    "SELECT p.*,COALESCE((SELECT json_agg(pt ORDER BY pt.position) FROM plan_tasks pt WHERE pt.plan_id=p.id),'[]') AS tasks FROM daily_plans p WHERE user_id=$1 AND plan_date=$2 ORDER BY revision DESC",
    [req.user.id, req.query.date],
  );
  res.json(rows);
});
app.post("/api/plans", auth, async (req, res) => {
  const b = z
    .object({ date, taskIds: z.array(uuid).max(30) })
    .strict()
    .parse(req.body);
  if (new Set(b.taskIds).size !== b.taskIds.length)
    throw fail(400, "Duplicate tasks in plan");
  parseDayWindow(b.date, req.user.timezone);
  res.status(201).json(
    await transaction(req.user.id, async (c) => {
      const {
        rows: [p],
      } = await c.query(
        "INSERT INTO daily_plans(user_id,plan_date,timezone,revision) SELECT $1,$2,$3,COALESCE(MAX(revision),0)+1 FROM daily_plans WHERE user_id=$1 AND plan_date=$2 RETURNING *",
        [req.user.id, b.date, req.user.timezone],
      );
      for (const [position, id] of b.taskIds.entries()) {
        const {
          rows: [t],
        } = await c.query("SELECT * FROM tasks WHERE user_id=$1 AND id=$2", [
          req.user.id,
          id,
        ]);
        if (!t) throw fail(404, "Task not found");
        await c.query(
          "INSERT INTO plan_tasks(user_id,plan_id,task_id,position,planned_minutes) VALUES($1,$2,$3,$4,$5)",
          [req.user.id, p.id, id, position, t.estimated_minutes],
        );
      }
      await c.query("UPDATE daily_plans SET frozen_at=now() WHERE id=$1", [
        p.id,
      ]);
      return { ...p, frozen: true };
    }),
  );
});
async function focusState(user) {
  return (
    await pool.query(
      `SELECT f.*,t.title,COALESCE((SELECT SUM(GREATEST(0,EXTRACT(EPOCH FROM(COALESCE(w.ended_at,clock_timestamp())-w.started_at)))) FROM work_segments w WHERE w.session_id=f.id),0)::float AS elapsed_seconds FROM focus_sessions f JOIN tasks t ON t.id=f.task_id WHERE f.user_id=$1 ORDER BY f.started_at DESC LIMIT 30`,
      [user],
    )
  ).rows;
}
app.get("/api/focus", auth, async (req, res) =>
  res.json(await focusState(req.user.id)),
);
app.post("/api/focus/start", auth, async (req, res) => {
  const b = z
    .object({
      taskId: uuid,
      minutes: z.number().int().min(1).max(480),
      requestKey: uuid,
    })
    .strict()
    .parse(req.body);
  const result = await transaction(req.user.id, async (c) => {
    const {
      rows: [old],
    } = await c.query(
      "SELECT * FROM focus_sessions WHERE user_id=$1 AND start_request_key=$2",
      [req.user.id, b.requestKey],
    );
    if (old) {
      if (old.task_id !== b.taskId || old.planned_seconds !== b.minutes * 60)
        throw fail(409, "Request key already used for another session");
      return old;
    }
    const {
      rows: [busy],
    } = await c.query(
      "SELECT * FROM focus_sessions WHERE user_id=$1 AND status!='finished'",
      [req.user.id],
    );
    if (busy) throw fail(409, "Finish your current focus session first");
    const {
      rows: [t],
    } = await c.query("SELECT * FROM tasks WHERE user_id=$1 AND id=$2", [
      req.user.id,
      b.taskId,
    ]);
    if (!t) throw fail(404, "Task not found");
    if (["completed", "abandoned"].includes(t.status))
      throw fail(409, "Reopen the task first");
    await c.query(
      "UPDATE tasks SET status='in_progress',first_started_at=COALESCE(first_started_at,now()),version=version+1 WHERE id=$1",
      [t.id],
    );
    await taskEvent(
      c,
      req.user.id,
      t.id,
      "focus_started",
      t.status,
      "in_progress",
    );
    const {
      rows: [f],
    } = await c.query(
      "INSERT INTO focus_sessions(user_id,task_id,planned_seconds,status,start_request_key,required_domains) VALUES($1,$2,$3,'active',$4,$5) RETURNING *",
      [req.user.id, t.id, b.minutes * 60, b.requestKey, t.required_domains],
    );
    await c.query(
      "INSERT INTO work_segments(user_id,session_id) VALUES($1,$2)",
      [req.user.id, f.id],
    );
    return f;
  });
  res.status(201).json(result);
});
app.post("/api/focus/:id/:action", auth, async (req, res) => {
  const id = uuid.parse(req.params.id),
    action = z.enum(["pause", "resume", "finish"]).parse(req.params.action);
  res.json(
    await transaction(req.user.id, async (c) => {
      const {
        rows: [f],
      } = await c.query(
        "SELECT * FROM focus_sessions WHERE user_id=$1 AND id=$2 FOR UPDATE",
        [req.user.id, id],
      );
      if (!f) throw fail(404, "Session not found");
      const target = { pause: "paused", resume: "active", finish: "finished" }[
        action
      ];
      if (f.status === target) return f;
      if (f.status === "finished") throw fail(409, "Session has finished");
      if (action === "resume")
        await c.query(
          "INSERT INTO work_segments(user_id,session_id) VALUES($1,$2)",
          [req.user.id, id],
        );
      else
        await c.query(
          "UPDATE work_segments SET ended_at=GREATEST(started_at,clock_timestamp()) WHERE user_id=$1 AND session_id=$2 AND ended_at IS NULL",
          [req.user.id, id],
        );
      await taskEvent(c, req.user.id, f.task_id, "focus_" + action, null, null);
      return (
        await c.query(
          "UPDATE focus_sessions SET status=$3,ended_at=CASE WHEN $3='finished' THEN GREATEST(started_at,now()) ELSE NULL END WHERE user_id=$1 AND id=$2 RETURNING *",
          [req.user.id, id, target],
        )
      ).rows[0];
    }),
  );
});
app.get("/api/checkins", auth, async (req, res) =>
  res.json(
    (
      await pool.query(
        "SELECT * FROM checkins WHERE user_id=$1 ORDER BY recorded_at DESC LIMIT 100",
        [req.user.id],
      )
    ).rows,
  ),
);
app.post("/api/checkins", auth, async (req, res) => {
  const rating = z.number().int().min(1).max(5).nullable().optional();
  const b = z
    .object({
      focus: rating,
      stress: rating,
      energy: rating,
      note: z.string().max(1000).optional(),
    })
    .strict()
    .refine(
      (b) => b.focus || b.stress || b.energy,
      "Provide at least one rating",
    )
    .parse(req.body);
  res
    .status(201)
    .json(
      (
        await pool.query(
          "INSERT INTO checkins(user_id,focus,stress,energy,note) VALUES($1,$2,$3,$4,$5) RETURNING *",
          [
            req.user.id,
            b.focus ?? null,
            b.stress ?? null,
            b.energy ?? null,
            b.note || null,
          ],
        )
      ).rows[0],
    );
});
app.delete("/api/checkins/:id", auth, async (req, res) => {
  uuid.parse(req.params.id);
  const r = await pool.query(
    "DELETE FROM checkins WHERE user_id=$1 AND id=$2",
    [req.user.id, req.params.id],
  );
  if (!r.rowCount) throw fail(404, "Check-in not found");
  res.json({ ok: true });
});
app.get("/api/devices", auth, async (req, res) =>
  res.json(
    (
      await pool.query(
        "SELECT id,label,tracking_enabled,consent_epoch,created_at,last_seen_at,expires_at,revoked_at FROM devices WHERE user_id=$1 ORDER BY created_at DESC",
        [req.user.id],
      )
    ).rows,
  ),
);
app.post("/api/devices", auth, async (req, res) => {
  const b = z.object({ label: text }).strict().parse(req.body),
    t = token();
  const {
    rows: [d],
  } = await pool.query(
    "INSERT INTO devices(user_id,label,token_hash) VALUES($1,$2,$3) RETURNING id,label,expires_at",
    [req.user.id, b.label, hashToken(t)],
  );
  res.status(201).json({ ...d, token: t });
});
app.post("/api/devices/:id/revoke", auth, async (req, res) => {
  uuid.parse(req.params.id);
  await transaction(req.user.id, async (c) => {
    const {
      rows: [d],
    } = await c.query(
      "UPDATE devices SET tracking_enabled=false,revoked_at=now(),consent_epoch=consent_epoch+1 WHERE user_id=$1 AND id=$2 RETURNING *",
      [req.user.id, req.params.id],
    );
    if (!d) throw fail(404, "Device not found");
    await c.query(
      "INSERT INTO consent_events(user_id,device_id,granted,epoch) VALUES($1,$2,false,$3)",
      [req.user.id, d.id, d.consent_epoch],
    );
  });
  res.json({ ok: true });
});
async function device(req, res, next) {
  try {
    const t = req.headers.authorization?.match(
      /^Bearer ([A-Za-z0-9_-]{40,100})$/,
    )?.[1];
    if (!t) throw fail(401, "Pair the extension first");
    const {
      rows: [d],
    } = await pool.query(
      "SELECT * FROM devices WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now()",
      [hashToken(t)],
    );
    if (!d) throw fail(401, "Device token expired or revoked");
    req.device = d;
    next();
  } catch (e) {
    next(e);
  }
}
app.get("/api/extension/status", device, async (req, res) => {
  const {
    rows: [prefs],
  } = await pool.query(
    "SELECT banned_domains FROM user_preferences WHERE user_id=$1",
    [req.device.user_id],
  );
  res.json({
    id: req.device.id,
    userId: req.device.user_id,
    trackingEnabled: req.device.tracking_enabled,
    epoch: req.device.consent_epoch,
    bannedDomains: prefs?.banned_domains || [],
    policy: "domains-only-v1",
  });
});
app.post("/api/extension/consent", device, async (req, res) => {
  const b = z.object({ enabled: z.boolean() }).strict().parse(req.body);
  const d = await transaction(req.device.user_id, async (c) => {
    const {
      rows: [current],
    } = await c.query("SELECT * FROM devices WHERE id=$1 FOR UPDATE", [
      req.device.id,
    ]);
    if (!current || current.revoked_at || +current.expires_at < Date.now())
      throw fail(401, "Device token revoked");
    const {
      rows: [d],
    } = await c.query(
      "UPDATE devices SET tracking_enabled=$2,consent_epoch=consent_epoch+1 WHERE id=$1 RETURNING *",
      [current.id, b.enabled],
    );
    await c.query(
      "INSERT INTO consent_events(user_id,device_id,granted,epoch) VALUES($1,$2,$3,$4)",
      [d.user_id, d.id, b.enabled, d.consent_epoch],
    );
    return d;
  });
  res.json({ trackingEnabled: d.tracking_enabled, epoch: d.consent_epoch });
});
const instant = z.iso.datetime({ offset: true });
const hostname = z
  .string()
  .max(253)
  .regex(/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/)
  .refine((d) => !d.includes("..") && !d.includes("/"));
const activity = z.discriminatedUnion("type", [
  z
    .object({
      eventId: uuid,
      type: z.literal("interval"),
      at: instant,
      start: instant,
      end: instant,
      state: z.enum(["active", "idle"]),
      domain: hostname.nullable(),
      category: z.enum(CATEGORIES),
    })
    .strict(),
  z
    .object({ eventId: uuid, type: z.literal("tab_switch"), at: instant })
    .strict(),
]);
app.post("/api/extension/events", device, async (req, res) => {
  const b = z
    .object({
      epoch: z.number().int().nonnegative(),
      events: z.array(activity).min(1).max(200),
    })
    .strict()
    .parse(req.body);
  const now = Date.now();
  for (const e of b.events) {
    if (+new Date(e.at) > now + 60000 || +new Date(e.at) < now - 7 * 86400000)
      throw fail(400, "Event outside permitted upload window");
    if (e.type === "interval") {
      const a = +new Date(e.start),
        end = +new Date(e.end);
      if (
        end <= a ||
        end - a > 61000 ||
        end !== +new Date(e.at) ||
        a < now - 7 * 86400000
      )
        throw fail(400, "Invalid observation interval");
      if (
        (e.state === "active" && !e.domain) ||
        (e.state === "idle" && e.domain !== null)
      )
        throw fail(400, "Invalid domain for observation state");
    }
  }
  const accepted = await transaction(req.device.user_id, async (c) => {
    const {
      rows: [d],
    } = await c.query("SELECT * FROM devices WHERE id=$1 FOR UPDATE", [
      req.device.id,
    ]);
    if (!d || d.revoked_at || +d.expires_at < now)
      throw fail(401, "Device revoked");
    if (!d.tracking_enabled || d.consent_epoch !== b.epoch)
      throw fail(409, "Tracking consent changed; discard queued events");
    const ids = [];
    for (const e of b.events) {
      const { filter, digest, doc } = buildActivityDoc(e, d, b.epoch);
      const existing = await events.findOne(filter, {
        projection: { digest: 1 },
      });
      if (existing && existing.digest !== digest)
        throw fail(409, "Event identity reused with different contents");
      await events.updateOne(filter, { $setOnInsert: doc }, { upsert: true });
      ids.push(e.eventId);
    }
    // Run for retries too: Mongo may have committed before a SQL rollback.
    // Range union prevents duplicated or overlapping device uploads adding time.
    await creditObservations(c, d.user_id, b.events, now);
    await c.query("UPDATE devices SET last_seen_at=now() WHERE id=$1", [d.id]);
    return ids;
  });
  res.json({ accepted });
});
app.get("/api/activity", auth, async (req, res) => {
  const day = date.parse(req.query.date);
  const { start, end } = parseDayWindow(day, req.user.timezone);
  const limit = z.coerce.number().int().min(1).max(200).default(100).parse(req.query.limit);
  const filter = { userId: req.user.id, expiresAt: { $gt: new Date() },
    at: { $gte: new Date(start), $lt: new Date(end + 61000) },
    $or: [{ type: "interval", start: { $lt: new Date(end) }, end: { $gt: new Date(start) } },
          { type: "tab_switch", at: { $lt: new Date(end) } }] };
  if (req.query.before) {
    const before = new Date(z.iso.datetime({ offset: true }).parse(req.query.before));
    const eventId = uuid.parse(req.query.eventId);
    const deviceId = uuid.parse(req.query.deviceId);
    filter.$and = [{ $or: [{ at: { $lt: before } }, { at: before, eventId: { $lt: eventId } },
      { at: before, eventId, deviceId: { $lt: deviceId } }] }];
  }
  const rows = await events.find(filter, { projection: { _id: 0, digest: 0, userId: 0 } })
    .sort({ at: -1, eventId: -1, deviceId: -1 }).limit(limit + 1).toArray();
  const more = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  res.json({ items, next: more ? { before: last.at, eventId: last.eventId, deviceId: last.deviceId } : null });
});
app.delete("/api/activity", auth, async (req, res) => {
  await transaction(req.user.id, async (c) => {
    const { rows: devices } = await c.query(
      "UPDATE devices SET tracking_enabled=false,consent_epoch=consent_epoch+1 WHERE user_id=$1 RETURNING *",
      [req.user.id],
    );
    for (const d of devices)
      await c.query(
        "INSERT INTO consent_events(user_id,device_id,granted,epoch) VALUES($1,$2,false,$3)",
        [d.user_id, d.id, d.consent_epoch],
      );
  });
  await transaction(req.user.id, async (c) => {
    await c.query("UPDATE focus_sessions SET verified_ranges='[]',verified_seconds=0 WHERE user_id=$1", [req.user.id]);
    await events.deleteMany({ userId: req.user.id });
  });
  res.json({
    ok: true,
    message:
      "Browser events deleted and tracking disabled. Re-enable in the extension to begin a new consent epoch.",
  });
});
app.get("/api/reports/daily", auth, async (req, res) => {
  const day = date.parse(req.query.date),
    { start, end } = parseDayWindow(day, req.user.timezone);
  const raw = await events
    .find({
      userId: req.user.id,
      expiresAt: { $gt: new Date() },
      at: { $gte: new Date(start), $lt: new Date(end + 61000) },
    })
    .limit(100001)
    .toArray();
  if (raw.length > 100000) throw fail(422, "Daily event limit exceeded");
  const segments = (
    await pool.query(
      "SELECT started_at,GREATEST(started_at,COALESCE(ended_at,clock_timestamp())) AS ended_at FROM work_segments WHERE user_id=$1 AND started_at<$3 AND COALESCE(ended_at,clock_timestamp())>$2",
      [req.user.id, new Date(start), new Date(end)],
    )
  ).rows;
  const { rows: verifiedSessions } = await pool.query(
    "SELECT verified_ranges FROM focus_sessions WHERE user_id=$1 AND started_at<$3 AND (ended_at IS NULL OR ended_at>$2)",
    [req.user.id, new Date(start), new Date(end)]);
  const checkins = (
    await pool.query(
      "SELECT * FROM checkins WHERE user_id=$1 AND recorded_at>=$2 AND recorded_at<$3 ORDER BY recorded_at",
      [req.user.id, new Date(start), new Date(end)],
    )
  ).rows;
  const completed = (
    await pool.query(
      "SELECT COUNT(DISTINCT task_id)::int AS count FROM task_events WHERE user_id=$1 AND new_status='completed' AND occurred_at>=$2 AND occurred_at<$3",
      [req.user.id, new Date(start), new Date(end)],
    )
  ).rows[0].count;
  const plans = (
    await pool.query(
      `SELECT p.*, (SELECT COUNT(*)::int FROM plan_tasks WHERE plan_id=p.id) AS total,(SELECT COUNT(*)::int FROM plan_tasks pt WHERE pt.plan_id=p.id AND EXISTS(SELECT 1 FROM task_events e WHERE e.user_id=p.user_id AND e.task_id=pt.task_id AND e.new_status='completed' AND e.occurred_at>=p.frozen_at AND e.occurred_at<$3)) AS completed FROM daily_plans p WHERE user_id=$1 AND plan_date=$2 ORDER BY revision LIMIT 1`,
      [req.user.id, day, new Date(end)],
    )
  ).rows[0];
  const allTasks = (
    await pool.query(
      "SELECT id,parent_task_id,status,estimated_minutes,created_at,first_started_at,completed_at FROM tasks WHERE user_id=$1",
      [req.user.id],
    )
  ).rows;
  const taskSegments = (
    await pool.query(
      "SELECT f.task_id,w.started_at,GREATEST(w.started_at,COALESCE(w.ended_at,clock_timestamp())) AS ended_at FROM work_segments w JOIN focus_sessions f ON f.id=w.session_id WHERE w.user_id=$1",
      [req.user.id],
    )
  ).rows;
  const allCheckpoints = (
    await pool.query(
      "SELECT task_id,created_at FROM task_checkpoints WHERE user_id=$1",
      [req.user.id],
    )
  ).rows;
  const consentEpochDrift = (
    await pool.query(
      "SELECT COUNT(*)::int AS count FROM v_consent_epoch_drift WHERE user_id=$1",
      [req.user.id],
    )
  ).rows[0].count;
  const mirroredTaskEvents = journal
    ? await journal.countDocuments({ userId: req.user.id })
    : 0;
  res.json({
    date: day,
    timezone: req.user.timezone,
    generatedAt: new Date().toISOString(),
    activity: activityReport(raw, start, end, req.user.timezone, {
      segments,
      checkins,
    }),
    verifiedFocusSeconds: unionSeconds(verifiedSessions.flatMap(s => s.verified_ranges), start, end),
    focusSeconds: unionSeconds(
      segments.map((s) => [+s.started_at, +s.ended_at]),
      start,
      end,
    ),
    completedTasks: completed,
    plan: plans
      ? {
          ...plans,
          completionRatio: plans.total ? plans.completed / plans.total : null,
        }
      : null,
    workflow: workflowMetrics(allTasks, taskSegments, allCheckpoints),
    mirroredTaskEvents,
    consentEpochDrift,
    checkins,
    highestReportedStress: checkins
      .filter((c) => c.stress !== null)
      .sort((a, b) => b.stress - a.stress)
      .slice(0, 1),
    lowestReportedFocus: checkins
      .filter((c) => c.focus !== null)
      .sort((a, b) => a.focus - b.focus)
      .slice(0, 1),
    note: "Recorded browser activity and optional self-reports; not a measurement of attention or ADHD severity.",
  });
});
app.get("/api/reports/rhythm", auth, async (req, res) => {
  const daysCount = z.coerce.number().int().min(7).max(30).default(14).parse(req.query.days);
  const tz = req.user.timezone || "UTC";
  const localToday = DateTime.now().setZone(tz).startOf("day");
  const daySpecs = [];
  for (let i = daysCount - 1; i >= 0; i--) {
    const dt = localToday.minus({ days: i });
    const iso = dt.toISODate();
    const { start, end } = parseDayWindow(iso, tz);
    daySpecs.push({ date: iso, shortLabel: dt.toFormat("MMM d"), start, end });
  }
  const rangeStart = daySpecs[0].start;
  const rangeEnd = daySpecs[daySpecs.length - 1].end;
  const now = new Date();
  const [segRes, taskRes, chkRes, rawEvents] = await Promise.all([
    pool.query(
      "SELECT started_at,GREATEST(started_at,COALESCE(ended_at,clock_timestamp())) AS ended_at FROM work_segments WHERE user_id=$1 AND started_at<$3 AND COALESCE(ended_at,clock_timestamp())>$2",
      [req.user.id, new Date(rangeStart), new Date(rangeEnd)],
    ),
    pool.query(
      "SELECT completed_at FROM tasks WHERE user_id=$1 AND status='completed' AND completed_at>=$2 AND completed_at<$3",
      [req.user.id, new Date(rangeStart), new Date(rangeEnd)],
    ),
    pool.query(
      "SELECT focus,recorded_at FROM checkins WHERE user_id=$1 AND recorded_at>=$2 AND recorded_at<$3",
      [req.user.id, new Date(rangeStart), new Date(rangeEnd)],
    ),
    events
      .find(
        {
          userId: req.user.id,
          expiresAt: { $gt: now },
          type: "interval",
          state: "active",
          at: { $gte: new Date(rangeStart), $lt: new Date(rangeEnd + 61000) },
        },
        { projection: { start: 1, end: 1, _id: 0 } },
      )
      .limit(100001)
      .toArray(),
  ]);
  const segPairs = segRes.rows.map((s) => [+new Date(s.started_at), +new Date(s.ended_at)]);
  const actPairs = rawEvents.map((e) => [+new Date(e.start), +new Date(e.end)]);
  const completedTimes = taskRes.rows.map((r) => +new Date(r.completed_at));
  const checkinsParsed = chkRes.rows.map((c) => ({ at: +new Date(c.recorded_at), focus: c.focus }));
  let activeDaysCount = 0;
  let totalFocusSeconds = 0;
  let totalActiveSeconds = 0;
  let totalCompletedTasks = 0;
  const days = daySpecs.map((d) => {
    const focusSeconds = Math.round(unionSeconds(segPairs, d.start, d.end));
    const activeSeconds = Math.round(unionSeconds(actPairs, d.start, d.end));
    const completedTasks = completedTimes.filter((ts) => ts >= d.start && ts < d.end).length;
    const dayChecks = checkinsParsed.filter((c) => c.at >= d.start && c.at < d.end);
    const focusVals = dayChecks.map((c) => c.focus).filter((v) => v !== null && v !== undefined);
    const avgFocus = focusVals.length
      ? Math.round((focusVals.reduce((a, b) => a + b, 0) / focusVals.length) * 10) / 10
      : null;
    let level = 0;
    if (focusSeconds >= 2700 || (focusSeconds >= 1500 && completedTasks >= 1)) level = 4;
    else if (focusSeconds >= 1500 || completedTasks >= 2) level = 3;
    else if (focusSeconds >= 600 || completedTasks >= 1 || activeSeconds >= 1200) level = 2;
    else if (focusSeconds > 0 || activeSeconds >= 60 || dayChecks.length > 0) level = 1;
    if (level > 0) activeDaysCount++;
    totalFocusSeconds += focusSeconds;
    totalActiveSeconds += activeSeconds;
    totalCompletedTasks += completedTasks;
    return {
      date: d.date,
      shortLabel: d.shortLabel,
      focusSeconds,
      activeSeconds,
      completedTasks,
      checkins: dayChecks.length,
      avgFocus,
      level,
    };
  });
  res.json({
    timezone: tz,
    daysCount,
    activeDaysCount,
    totalFocusSeconds,
    totalActiveSeconds,
    totalCompletedTasks,
    days,
  });
});
app.get("/api/ml/analysis", auth, async (req, res) => {
  const day = date.parse(req.query.date),
    { start, end } = parseDayWindow(day, req.user.timezone);
  const windowStart = end - 14 * 86400000;
  const now = new Date();
  const [
    raw,
    segRes,
    chkRes,
    prefRes,
    openRes,
    statRes,
    mongoActivityCount,
    mongoMirrorCount,
  ] = await Promise.all([
    events
      .find({
        userId: req.user.id,
        expiresAt: { $gt: now },
        at: { $gte: new Date(windowStart), $lt: new Date(end + 61000) },
      })
      .limit(100001)
      .toArray(),
    pool.query(
      `SELECT w.started_at, GREATEST(w.started_at, COALESCE(w.ended_at, clock_timestamp())) AS ended_at,
              f.required_domains, f.task_id
       FROM work_segments w
       JOIN focus_sessions f ON f.id=w.session_id AND f.user_id=w.user_id
       WHERE w.user_id=$1 AND w.started_at<$3 AND COALESCE(w.ended_at, clock_timestamp())>$2`,
      [req.user.id, new Date(windowStart), new Date(end)],
    ),
    pool.query(
      `SELECT focus, stress, energy, recorded_at
       FROM checkins
       WHERE user_id=$1 AND recorded_at>=$2 AND recorded_at<$3
       ORDER BY recorded_at`,
      [req.user.id, new Date(windowStart), new Date(end)],
    ),
    pool.query(
      "SELECT banned_domains FROM user_preferences WHERE user_id=$1",
      [req.user.id],
    ),
    pool.query(
      `SELECT t.id, t.title, t.status, t.parent_task_id, t.estimated_minutes, t.required_domains,
              ROUND(COALESCE((SELECT SUM(f.verified_seconds) FROM focus_sessions f WHERE f.task_id=t.id),0)::numeric,3)::float AS verified_seconds
       FROM tasks t
       WHERE t.user_id=$1 AND t.status NOT IN('completed','abandoned')
       ORDER BY t.created_at LIMIT 20`,
      [req.user.id],
    ),
    pool.query(
      `SELECT
         (SELECT count(*)::int FROM tasks WHERE user_id=$1) AS tasks,
         (SELECT count(*)::int FROM focus_sessions WHERE user_id=$1) AS sessions,
         (SELECT count(*)::int FROM work_segments WHERE user_id=$1) AS segments,
         (SELECT count(*)::int FROM checkins WHERE user_id=$1) AS checkins,
         (SELECT count(*)::int FROM outbox_events WHERE user_id=$1) AS outbox_total,
         (SELECT count(*)::int FROM outbox_events WHERE user_id=$1 AND processed_at IS NOT NULL) AS outbox_processed,
         (SELECT count(*)::int FROM v_consent_epoch_drift WHERE user_id=$1) AS consent_epoch_drift`,
      [req.user.id],
    ),
    events.countDocuments({ userId: req.user.id, expiresAt: { $gt: now } }),
    journal ? journal.countDocuments({ userId: req.user.id }) : Promise.resolve(0),
  ]);
  if (raw.length > 100000) throw fail(422, "Analysis event limit exceeded");
  const pgStats = statRes.rows[0] || {};
  const pgContext = {
    segments: segRes.rows,
    checkins: chkRes.rows,
    bannedDomains: prefRes.rows[0]?.banned_domains || [],
    openTasks: openRes.rows,
    polyglotHealth: {
      postgres: {
        tasks: pgStats.tasks || 0,
        sessions: pgStats.sessions || 0,
        segments: pgStats.segments || 0,
        checkins: pgStats.checkins || 0,
        outboxTotal: pgStats.outbox_total || 0,
        outboxProcessed: pgStats.outbox_processed || 0,
        outboxSyncPct:
          pgStats.outbox_total > 0
            ? Math.round((pgStats.outbox_processed / pgStats.outbox_total) * 100)
            : 100,
        consentEpochDrift: pgStats.consent_epoch_drift || 0,
      },
      mongodb: {
        activityEvents: mongoActivityCount || 0,
        taskEventMirror: mongoMirrorCount || 0,
      },
    },
  };
  res.json({
    date: day,
    timezone: req.user.timezone,
    generatedAt: new Date().toISOString(),
    ...analyzeBehavior(raw, start, end, req.user.timezone, pgContext),
  });
});
app.post("/api/workspace/sample", auth, async (req, res) => {
  const existing = await pool.query(
    "SELECT 1 FROM projects WHERE user_id=$1 AND name='Systems & Databases' LIMIT 1",
    [req.user.id],
  );
  if (existing.rowCount) {
    const { rows: [prefRow] } = await pool.query(
      "SELECT banned_domains FROM user_preferences WHERE user_id=$1",
      [req.user.id],
    );
    return res.json({ ok: true, alreadyLoaded: true, bannedDomains: prefRow?.banned_domains || [] });
  }

  const tz = req.user.timezone || "UTC";
  const localToday = DateTime.now().setZone(tz).startOf("day");
  const todayIso = localToday.toISODate();
  const todayWin = parseDayWindow(todayIso, tz);
  const nowMs = Date.now();

  const slot0End = Math.max(todayWin.start + 180000, Math.min(nowMs - 60000, todayWin.start + 14 * 3600000));
  const slot0Start = Math.max(todayWin.start + 60000, slot0End - 1500000);
  const dayStart = (daysAgo) =>
    parseDayWindow(localToday.minus({ days: daysAgo }).toISODate(), tz).start;

  const t1Created = new Date(dayStart(4) + 8 * 3600000);
  const t4Created = new Date(dayStart(3) + 8 * 3600000);
  const t4DoneAt = new Date(dayStart(1) + 12 * 3600000);

  const histSlots = [
    { daysAgo: 1, taskKey: "t1", hour: 10 },
    { daysAgo: 2, taskKey: "t4", hour: 10 },
    { daysAgo: 3, taskKey: "t4", hour: 9 },
  ].map((h) => {
    const startMs = dayStart(h.daysAgo) + h.hour * 3600000;
    return { ...h, startMs, endMs: startMs + 1800000 };
  });

  const batch = [];
  const pushIv = (a, b, domain, state = "active", category = "study") => {
    if (b <= a) return;
    batch.push({
      eventId: randomUUID(),
      type: "interval",
      start: new Date(a).toISOString(),
      end: new Date(b).toISOString(),
      at: new Date(b).toISOString(),
      state,
      domain: state === "active" ? domain : null,
      category: state === "active" ? category : "uncategorized",
    });
  };
  const pushSw = (at) =>
    batch.push({ eventId: randomUUID(), type: "tab_switch", at: new Date(at).toISOString() });

  const verifiedRanges = [];
  const splitPoint = slot0Start + Math.floor((slot0End - slot0Start) * 0.84);
  for (let ts = slot0Start; ts < splitPoint; ts += 30000) {
    const te = Math.min(ts + 30000, splitPoint);
    const dom = ts % 60000 < 30000 ? "developer.mozilla.org" : "postgresql.org";
    pushIv(ts, te, dom, "active", "study");
    verifiedRanges.push([ts, te]);
  }
  for (let ts = splitPoint; ts < slot0End; ts += 30000) {
    const te = Math.min(ts + 30000, slot0End);
    pushIv(ts, te, "youtube.com", "active", "leisure");
    if (ts + 5000 < te) pushSw(ts + 5000);
  }
  const verifiedSec = Math.round(unionSeconds(verifiedRanges) * 1000) / 1000;

  const pgOut = await transaction(req.user.id, async (c) => {
    const {
      rows: [pSys],
    } = await c.query("INSERT INTO projects(user_id,name) VALUES($1,$2) RETURNING *", [
      req.user.id,
      "Systems & Databases",
    ]);
    const {
      rows: [pAlgo],
    } = await c.query("INSERT INTO projects(user_id,name) VALUES($1,$2) RETURNING *", [
      req.user.id,
      "Algorithms Seminar",
    ]);

    const {
      rows: [t1],
    } = await c.query(
      "INSERT INTO tasks(user_id,project_id,title,status,estimated_minutes,required_domains,created_at,first_started_at) VALUES($1,$2,$3,'in_progress',25,$4,$5,$6) RETURNING *",
      [
        req.user.id,
        pSys.id,
        "Implement B-Tree range scan",
        ["developer.mozilla.org", "postgresql.org"],
        t1Created,
        new Date(histSlots[0].startMs),
      ],
    );
    await taskEvent(c, req.user.id, t1.id, "created", null, "planned");
    await taskEvent(c, req.user.id, t1.id, "status_changed", "planned", "in_progress");
    await c.query(
      "INSERT INTO task_checkpoints(user_id,task_id,resume_note,created_at) VALUES($1,$2,$3,$4)",
      [
        req.user.id,
        t1.id,
        "Stopped at leaf-node split boundary — test duplicate keys next.",
        new Date(slot0End),
      ],
    );

    const {
      rows: [t2],
    } = await c.query(
      "INSERT INTO tasks(user_id,project_id,title,status,estimated_minutes,required_domains) VALUES($1,$2,$3,'planned',25,$4) RETURNING *",
      [req.user.id, pAlgo.id, "Solve graph traversal problem set", ["leetcode.com"]],
    );
    await taskEvent(c, req.user.id, t2.id, "created", null, "planned");

    const {
      rows: [t3],
    } = await c.query(
      "INSERT INTO tasks(user_id,project_id,title,status,estimated_minutes) VALUES($1,$2,$3,'planned',30) RETURNING *",
      [req.user.id, pSys.id, "Summarize concurrency control notes"],
    );
    await taskEvent(c, req.user.id, t3.id, "created", null, "planned");
    for (const [subTitle, subMin] of [
      ["Outline MVCC vs 2PL tradeoffs", 15],
      ["Add 3 SQL isolation examples", 15],
    ]) {
      const {
        rows: [sub],
      } = await c.query(
        "INSERT INTO tasks(user_id,project_id,parent_task_id,title,estimated_minutes) VALUES($1,$2,$3,$4,$5) RETURNING *",
        [req.user.id, pSys.id, t3.id, subTitle, subMin],
      );
      await taskEvent(c, req.user.id, sub.id, "created", null, "planned");
    }

    const {
      rows: [t4],
    } = await c.query(
      "INSERT INTO tasks(user_id,project_id,title,status,estimated_minutes,created_at,first_started_at,completed_at) VALUES($1,$2,$3,'completed',20,$4,$5,$6) RETURNING *",
      [
        req.user.id,
        pSys.id,
        "Review lecture slides on indexing",
        t4Created,
        new Date(histSlots[2].startMs),
        t4DoneAt,
      ],
    );
    await taskEvent(c, req.user.id, t4.id, "created", null, "planned");
    await c.query(
      "INSERT INTO task_events(user_id,task_id,event_type,old_status,new_status,occurred_at) VALUES($1,$2,'status_changed','in_progress','completed',$3)",
      [req.user.id, t4.id, t4DoneAt],
    );

    const {
      rows: [t5],
    } = await c.query(
      "INSERT INTO tasks(user_id,title,status,estimated_minutes,due_at) VALUES($1,$2,'postponed',15,$3) RETURNING *",
      [req.user.id, "Draft weekly reflection outline", new Date(nowMs + 2 * 86400000)],
    );
    await taskEvent(c, req.user.id, t5.id, "created", null, "planned");

    const planExists = await c.query(
      "SELECT 1 FROM daily_plans WHERE user_id=$1 AND plan_date=$2 LIMIT 1",
      [req.user.id, todayIso],
    );
    if (!planExists.rowCount) {
      const {
        rows: [plan],
      } = await c.query(
        "INSERT INTO daily_plans(user_id,plan_date,timezone,revision) VALUES($1,$2,$3,1) RETURNING *",
        [req.user.id, todayIso, tz],
      );
      for (const [pos, taskRow] of [t1, t2, t3].entries()) {
        await c.query(
          "INSERT INTO plan_tasks(user_id,plan_id,task_id,position,planned_minutes) VALUES($1,$2,$3,$4,$5)",
          [req.user.id, plan.id, taskRow.id, pos, taskRow.estimated_minutes],
        );
      }
      await c.query("UPDATE daily_plans SET frozen_at=now() WHERE id=$1", [plan.id]);
    }

    const {
      rows: [pref],
    } = await c.query("SELECT banned_domains FROM user_preferences WHERE user_id=$1", [
      req.user.id,
    ]);
    const mergedBanned = [
      ...new Set([...(pref?.banned_domains || []), "youtube.com", "reddit.com"]),
    ]
      .sort()
      .slice(0, 100);
    await c.query("UPDATE user_preferences SET banned_domains=$2 WHERE user_id=$1", [
      req.user.id,
      mergedBanned,
    ]);

    const taskByKey = { t1, t4 };
    const sessionSpecs = [
      {
        task: t1,
        startMs: slot0Start,
        endMs: slot0End,
        plannedSeconds: 1500,
        requiredDomains: t1.required_domains,
        ranges: verifiedRanges,
        verifiedSeconds: verifiedSec,
      },
      ...histSlots.map((h) => ({
        task: taskByKey[h.taskKey],
        startMs: h.startMs,
        endMs: h.endMs,
        plannedSeconds: 1800,
        requiredDomains: taskByKey[h.taskKey].required_domains || [],
        ranges: [],
        verifiedSeconds: 0,
      })),
    ];
    let insertedSessions = 0;
    for (const s of sessionSpecs) {
      const overlap = await c.query(
        "SELECT 1 FROM work_segments WHERE user_id=$1 AND tstzrange(started_at,COALESCE(ended_at,'infinity'::timestamptz),'[)') && tstzrange($2,$3,'[)') LIMIT 1",
        [req.user.id, new Date(s.startMs), new Date(s.endMs)],
      );
      if (overlap.rowCount) continue;
      const {
        rows: [sess],
      } = await c.query(
        "INSERT INTO focus_sessions(user_id,task_id,planned_seconds,status,started_at,ended_at,start_request_key,required_domains,verified_ranges,verified_seconds) VALUES($1,$2,$3,'finished',$4,$5,$6,$7,$8,$9) RETURNING id",
        [
          req.user.id,
          s.task.id,
          s.plannedSeconds,
          new Date(s.startMs),
          new Date(s.endMs),
          randomUUID(),
          s.requiredDomains,
          JSON.stringify(s.ranges),
          s.verifiedSeconds,
        ],
      );
      await c.query(
        "INSERT INTO work_segments(user_id,session_id,started_at,ended_at) VALUES($1,$2,$3,$4)",
        [req.user.id, sess.id, new Date(s.startMs), new Date(s.endMs)],
      );
      insertedSessions++;
    }

    const checkinSpecs = [
      { ts: slot0Start + 300000, focus: 5, stress: 1, energy: 5, note: "Deep flow in B-tree leaf logic." },
      { ts: histSlots[0].startMs + 600000, focus: 4, stress: 2, energy: 4, note: "Steady morning reading." },
      { ts: dayStart(1) + 21 * 3600000, focus: 2, stress: 5, energy: 2, note: "Late-night fatigue and context switching." },
      { ts: histSlots[1].startMs + 600000, focus: 5, stress: 1, energy: 5, note: "Clean indexing notes pass." },
      { ts: dayStart(2) + 21 * 3600000, focus: 2, stress: 4, energy: 2, note: "Hard to stay on one tab after dinner." },
    ];
    for (const ck of checkinSpecs) {
      await c.query(
        "INSERT INTO checkins(user_id,focus,stress,energy,note,recorded_at) VALUES($1,$2,$3,$4,$5,$6)",
        [req.user.id, ck.focus, ck.stress, ck.energy, ck.note, new Date(ck.ts)],
      );
    }

    const {
      rows: [sampleDev],
    } = await c.query(
      "INSERT INTO devices(user_id,label,token_hash,tracking_enabled,consent_epoch,revoked_at) VALUES($1,'Study sample browser',$2,false,0,now()) RETURNING id,user_id",
      [req.user.id, hashToken(token())],
    );
    return {
      dev: sampleDev,
      bannedDomains: mergedBanned,
      calmPoints: [histSlots[0].startMs, histSlots[1].startMs, histSlots[2].startMs],
      noisyPoints: [
        { centerMs: dayStart(1) + 21 * 3600000, step: 2, dwellMs: 18000 },
        { centerMs: dayStart(2) + 21 * 3600000, step: 5, dwellMs: 26000 },
        { centerMs: dayStart(3) + 22 * 3600000, step: 1, dwellMs: 15000 },
      ],
      insertedSessions,
    };
  });

  // Calm focused morning windows across days -1..-3
  for (const startMs of pgOut.calmPoints) {
    for (let k = 0; k < 48; k++) {
      const a = startMs + k * 35000;
      const dom = ["postgresql.org", "developer.mozilla.org", "github.com"][k % 3];
      pushIv(a, a + 33000, dom, "active", "study");
    }
    pushSw(startMs + 600000);
    pushSw(startMs + 1200000);
  }
  // Varying-intensity evening bursts so baseline std > 0 across historical days
  for (const np of pgOut.noisyPoints) {
    for (let k = 0; k < 42; k++) {
      const a = np.centerMs - 900000 + k * 35000;
      const isIdle = k % 9 === 0;
      const dom = ["youtube.com", "reddit.com", "x.com"][k % 3];
      pushIv(a, a + (isIdle ? 20000 : np.dwellMs), dom, isIdle ? "idle" : "active", "leisure");
      if (!isIdle && k % np.step === 0) {
        pushSw(a + 3000);
        if (np.step === 1) pushSw(a + 8000);
      }
    }
  }

  const docs = batch.map((e) => buildActivityDoc(e, pgOut.dev, 1).doc);
  if (docs.length) await events.insertMany(docs, { ordered: false });
  await processOutbox();

  res.status(201).json({
    ok: true,
    alreadyLoaded: false,
    bannedDomains: pgOut.bannedDomains,
    seeded: {
      projects: 2,
      tasks: 7,
      sessions: pgOut.insertedSessions,
      checkins: 5,
      mongoEvents: docs.length,
    },
  });
});
app.get("/api/export", auth, async (req, res) => {
  const data = {
    exportedAt: new Date().toISOString(),
    user: {
      email: req.user.email,
      displayName: req.user.display_name,
      timezone: req.user.timezone,
    },
  };
  for (const table of [
    "projects",
    "tasks",
    "task_events",
    "daily_plans",
    "plan_tasks",
    "focus_sessions",
    "work_segments",
    "task_checkpoints",
    "checkins",
    "consent_events",
    "user_preferences",
  ])
    data[table] = (
      await pool.query(`SELECT * FROM ${table} WHERE user_id=$1`, [req.user.id])
    ).rows;
  data.auth_events = (
    await pool.query(
      "SELECT id,event_type,occurred_at FROM auth_events WHERE user_id=$1 ORDER BY occurred_at DESC",
      [req.user.id],
    )
  ).rows;
  data.activityEvents = await events
    .find(
      { userId: req.user.id, expiresAt: { $gt: new Date() } },
      { projection: { _id: 0, digest: 0 } },
    )
    .limit(100000)
    .toArray();
  data.activityExportLimit = 100000;
  res
    .set("Content-Disposition", 'attachment; filename="steady-export.json"')
    .json(data);
});
app.use("/api", (req, res) =>
  res.status(404).json({ error: "API route not found" }),
);
app.use(express.static(fileURLToPath(new URL("../../web", import.meta.url))));
app.use((err, req, res, next) => {
  if (err instanceof ZodError) {
    const fields = {};
    for (const issue of err.issues) {
      const k = issue.path.join(".");
      if (k && !fields[k]) fields[k] = issue.message;
    }
    return res.status(400).json({
      error: err.issues.map((i) => i.message).join("; "),
      fields,
    });
  }
  if (err.code === "23505") {
    if (err.constraint === "users_email_key") {
      return res.status(409).json({
        error: "An account with this email already exists",
        fields: { email: "An account with this email already exists" },
      });
    }
    return res.status(409).json({
      error: "This record already exists or conflicts with an active record",
    });
  }
  if (err.code === "23P01")
    return res
      .status(409)
      .json({ error: "This time segment overlaps an existing work segment" });
  if (err.code === "23000")
    return res.status(409).json({
      error: err.message || "Immutable history record cannot be modified",
    });
  if (err.code === "23503")
    return res
      .status(400)
      .json({ error: "Referenced record does not exist in your workspace" });
  if (err.code === "23514")
    return res
      .status(400)
      .json({ error: "Data violates a database constraint" });
  if (err.status)
    return res.status(err.status).json({
      error: err.message,
      ...(err.fields ? { fields: err.fields } : {}),
    });
  console.error("Request failed:", err.code || err.name);
  res.status(500).json({ error: "Request failed. Please try again." });
});
await initialize();
await pool.query("DELETE FROM auth_sessions WHERE expires_at<now()");
const worker = setInterval(() => processOutbox().catch(() => {}), 5000);
const server = app.listen(process.env.PORT || 3000, "0.0.0.0", () =>
  console.log(
    "Steady API and dashboard listening on port",
    process.env.PORT || 3000,
  ),
);
async function shutdown() {
  clearInterval(worker);
  server.close();
  await pool.end();
  await client.close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
