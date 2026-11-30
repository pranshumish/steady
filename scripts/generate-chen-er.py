#!/usr/bin/env python3
"""
Generate the conceptual Chen-notation ER diagram (docs/er-diagram-chen.svg)
for all 20 PostgreSQL 17 tables defined in db/001_schema.sql and
db/002_integrity_hardening.sql.

Pure standard-library Python; no third-party dependencies required.
Includes bounding-box collision detection across all nodes and elbow-segment
intersection checks against non-endpoint nodes.
"""

from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass, field
from html import escape
from typing import Dict, List, Optional, Tuple


CANVAS_W = 3800
CANVAS_H = 2620

FONT_FAMILY = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"

PALETTE = {
    "bg": "#ffffff",
    "title": "#0f172a",
    "subtitle": "#475569",
    "strong_fill": "#eff6ff",
    "strong_stroke": "#1e3a8a",
    "weak_fill": "#f0fdfa",
    "weak_stroke": "#0f766e",
    "assoc_fill": "#fffbeb",
    "assoc_stroke": "#b45309",
    "lookup_fill": "#f8fafc",
    "lookup_stroke": "#334155",
    "rel_fill": "#eef2ff",
    "rel_stroke": "#3730a3",
    "weak_rel_fill": "#f0fdfa",
    "weak_rel_stroke": "#0f766e",
    "attr_fill": "#ffffff",
    "attr_stroke": "#475569",
    "attr_derived_fill": "#f8fafc",
    "attr_derived_stroke": "#0f766e",
    "edge": "#334155",
    "edge_weak": "#0f766e",
    "edge_assoc": "#b45309",
    "attr_edge": "#94a3b8",
    "card_bg": "#ffffff",
    "card_text": "#0f172a",
    "note_text": "#475569",
    "legend_bg": "#f8fafc",
    "legend_stroke": "#cbd5e1",
}


@dataclass
class BoxNode:
    node_id: str
    cx: float
    cy: float
    w: float
    h: float
    kind: str  # strong | weak | assoc | lookup | legend | note
    label: str
    sublabel: Optional[str] = None

    def bbox(self) -> Tuple[float, float, float, float]:
        return (self.cx - self.w / 2, self.cy - self.h / 2, self.cx + self.w / 2, self.cy + self.h / 2)


@dataclass
class RelNode:
    node_id: str
    cx: float
    cy: float
    rx: float
    ry: float
    label: str
    identifying: bool = False
    sublabel: Optional[str] = None

    def bbox(self) -> Tuple[float, float, float, float]:
        return (self.cx - self.rx, self.cy - self.ry, self.cx + self.rx, self.cy + self.ry)


@dataclass
class AttrNode:
    node_id: str
    owner_id: str
    cx: float
    cy: float
    rx: float
    ry: float
    label: str
    key_kind: str = "none"  # none | pk | partial
    derived: bool = False
    uk: bool = False

    def bbox(self) -> Tuple[float, float, float, float]:
        return (self.cx - self.rx, self.cy - self.ry, self.cx + self.rx, self.cy + self.ry)


@dataclass
class Connector:
    src_id: str
    dst_id: str
    points: List[Tuple[float, float]]
    card_src: Optional[str] = None
    card_dst: Optional[str] = None
    total_src: bool = False
    total_dst: bool = False
    role_src: Optional[str] = None
    role_dst: Optional[str] = None
    color: str = PALETTE["edge"]
    card_src_offset: Tuple[float, float] = (0.0, 0.0)
    card_dst_offset: Tuple[float, float] = (0.0, 0.0)


def attr_rx(label: str, uk: bool = False) -> float:
    text = f"{label} {{UK}}" if uk else label
    return max(52.0, len(text) * 4.7 + 22.0)


def rel_rx(label: str) -> float:
    return max(66.0, len(label) * 5.0 + 30.0)


def seg_intersects_bbox(
    p1: Tuple[float, float],
    p2: Tuple[float, float],
    box: Tuple[float, float, float, float],
    pad: float = 2.0,
) -> bool:
    x1, y1 = p1
    x2, y2 = p2
    bx1, by1, bx2, by2 = box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad

    if max(x1, x2) < bx1 or min(x1, x2) > bx2 or max(y1, y2) < by1 or min(y1, y2) > by2:
        return False

    # Check if either endpoint is inside, or test segment against all 4 box edges
    def inside(x: float, y: float) -> bool:
        return bx1 <= x <= bx2 and by1 <= y <= by2

    if inside(x1, y1) or inside(x2, y2):
        return True

    def ccw(ax: float, ay: float, bx: float, by: float, cx: float, cy: float) -> float:
        return (cx - ax) * (by - ay) - (cy - ay) * (bx - ax)

    def cross(a1, a2, b1, b2) -> bool:
        d1 = ccw(*a1, *a2, *b1)
        d2 = ccw(*a1, *a2, *b2)
        d3 = ccw(*b1, *b2, *a1)
        d4 = ccw(*b1, *b2, *a2)
        return ((d1 > 0 and d2 < 0) or (d1 < 0 and d2 > 0)) and (
            (d3 > 0 and d4 < 0) or (d3 < 0 and d4 > 0)
        )

    corners = [(bx1, by1), (bx2, by1), (bx2, by2), (bx1, by2)]
    for i in range(4):
        if cross(p1, p2, corners[i], corners[(i + 1) % 4]):
            return True
    return False


def boundary_point(node: BoxNode | RelNode, target: Tuple[float, float]) -> Tuple[float, float]:
    dx = target[0] - node.cx
    dy = target[1] - node.cy
    if dx == 0 and dy == 0:
        return (node.cx, node.cy)
    if isinstance(node, BoxNode):
        hw, hh = node.w / 2, node.h / 2
        sx = abs(dx) / hw if hw else 0.0
        sy = abs(dy) / hh if hh else 0.0
        scale = max(sx, sy)
        return (node.cx + dx / scale, node.cy + dy / scale)
    # Diamond boundary |dx|/rx + |dy|/ry = 1
    denom = abs(dx) / node.rx + abs(dy) / node.ry
    return (node.cx + dx / denom, node.cy + dy / denom)


def ellipse_boundary_point(attr: AttrNode, target: Tuple[float, float]) -> Tuple[float, float]:
    dx = target[0] - attr.cx
    dy = target[1] - attr.cy
    if dx == 0 and dy == 0:
        return (attr.cx, attr.cy)
    denom = math.hypot(dx / attr.rx, dy / attr.ry)
    return (attr.cx + dx / denom, attr.cy + dy / denom)


def offset_polyline(pts: List[Tuple[float, float]], offset: float) -> List[Tuple[float, float]]:
    if len(pts) < 2:
        return pts
    out: List[Tuple[float, float]] = []
    for i in range(len(pts)):
        if i == 0:
            dx = pts[1][0] - pts[0][0]
            dy = pts[1][1] - pts[0][1]
        elif i == len(pts) - 1:
            dx = pts[-1][0] - pts[-2][0]
            dy = pts[-1][1] - pts[-2][1]
        else:
            dx = pts[i + 1][0] - pts[i - 1][0]
            dy = pts[i + 1][1] - pts[i - 1][1]
        length = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / length, dx / length
        out.append((pts[i][0] + nx * offset, pts[i][1] + ny * offset))
    return out


def build_diagram() -> Tuple[Dict[str, BoxNode], Dict[str, RelNode], List[AttrNode], List[Connector]]:
    boxes: Dict[str, BoxNode] = {}
    rels: Dict[str, RelNode] = {}
    attrs: List[AttrNode] = []
    conns: List[Connector] = []

    def add_box(node_id: str, cx: float, cy: float, w: float, h: float, kind: str, label: str, sublabel: Optional[str] = None):
        boxes[node_id] = BoxNode(node_id, cx, cy, w, h, kind, label, sublabel)

    def add_rel(node_id: str, cx: float, cy: float, label: str, identifying: bool = False, sublabel: Optional[str] = None):
        rels[node_id] = RelNode(node_id, cx, cy, rel_rx(label), 34.0, label, identifying, sublabel)

    def add_attr(owner_id: str, label: str, cx: float, cy: float, key_kind: str = "none", derived: bool = False, uk: bool = False):
        idx = len(attrs)
        attrs.append(AttrNode(f"attr_{owner_id}_{idx}", owner_id, cx, cy, attr_rx(label, uk), 18.0, label, key_kind, derived, uk))

    # ------------------------------------------------------------------
    # TIER 1: USERS (top center) + Standalone Lookup/Ledger (top right)
    # ------------------------------------------------------------------
    add_box("USERS", 1750, 255, 166, 50, "strong", "USERS")
    add_attr("USERS", "id", 1310, 168, key_kind="pk")
    add_attr("USERS", "email", 1475, 168, uk=True)
    add_attr("USERS", "password_hash", 1660, 168)
    add_attr("USERS", "display_name", 1850, 168)
    add_attr("USERS", "timezone", 2025, 168)
    add_attr("USERS", "created_at", 2185, 168)

    add_box("ACTIVITY_CATEGORIES", 3000, 255, 224, 50, "lookup", "ACTIVITY_CATEGORIES", "Mongo activity_events lookup")
    add_attr("ACTIVITY_CATEGORIES", "code", 2835, 170, key_kind="pk")
    add_attr("ACTIVITY_CATEGORIES", "label", 3000, 170)
    add_attr("ACTIVITY_CATEGORIES", "description", 3165, 170)

    add_box("SCHEMA_MIGRATIONS", 3525, 255, 214, 50, "lookup", "SCHEMA_MIGRATIONS", "SQL migration ledger")
    add_attr("SCHEMA_MIGRATIONS", "version", 3440, 170, key_kind="pk")
    add_attr("SCHEMA_MIGRATIONS", "applied_at", 3615, 170)

    # ------------------------------------------------------------------
    # TIER 2: Account-scoped Entities & Tier-1 Relationships from USERS
    # ------------------------------------------------------------------
    # 1. AUTH_SESSIONS
    add_rel("rel_authenticates", 230, 465, "authenticates")
    add_box("AUTH_SESSIONS", 230, 680, 176, 50, "strong", "AUTH_SESSIONS")
    add_attr("AUTH_SESSIONS", "id", 120, 775, key_kind="pk")
    add_attr("AUTH_SESSIONS", "token_hash", 330, 775, uk=True)
    add_attr("AUTH_SESSIONS", "csrf_token", 85, 850)
    add_attr("AUTH_SESSIONS", "expires_at", 240, 850)
    add_attr("AUTH_SESSIONS", "created_at", 395, 850)

    # 2. AUTH_EVENTS
    add_rel("rel_audits_auth", 685, 465, "audits")
    add_box("AUTH_EVENTS", 685, 680, 168, 50, "strong", "AUTH_EVENTS")
    add_attr("AUTH_EVENTS", "id", 575, 775, key_kind="pk")
    add_attr("AUTH_EVENTS", "email", 790, 775)
    add_attr("AUTH_EVENTS", "event_type", 590, 845)
    add_attr("AUTH_EVENTS", "occurred_at", 780, 845)

    # 3. USER_PREFERENCES (Weak Entity, 1:1 with USERS)
    add_rel("rel_configures", 1110, 465, "configures", identifying=True)
    add_box("USER_PREFERENCES", 1110, 680, 214, 62, "weak", "USER_PREFERENCES", "1:1 PK = USERS.id")
    add_attr("USER_PREFERENCES", "quiet_mode", 1025, 788)
    add_attr("USER_PREFERENCES", "reduced_motion", 1205, 788)

    # 4. PROJECTS
    add_rel("rel_owns_proj", 1545, 465, "owns")
    add_box("PROJECTS", 1545, 680, 160, 50, "strong", "PROJECTS")
    add_attr("PROJECTS", "id", 1365, 610, key_kind="pk")
    add_attr("PROJECTS", "name", 1365, 675)
    add_attr("PROJECTS", "created_at", 1365, 740)

    # 5. Center spine: USERS -- owns --> TASKS (diamond at x=1880, y=465)
    add_rel("rel_owns_task", 1880, 465, "owns")

    # 6. DAILY_PLANS
    add_rel("rel_freezes", 2380, 465, "freezes")
    add_box("DAILY_PLANS", 2380, 680, 168, 50, "strong", "DAILY_PLANS")
    add_attr("DAILY_PLANS", "id", 2565, 575, key_kind="pk")
    add_attr("DAILY_PLANS", "plan_date", 2590, 638)
    add_attr("DAILY_PLANS", "timezone", 2590, 700)
    add_attr("DAILY_PLANS", "revision", 2565, 762)
    add_attr("DAILY_PLANS", "frozen_at", 2600, 822)
    add_attr("DAILY_PLANS", "created_at", 2440, 822)

    # 7. CHECKINS
    add_rel("rel_reports", 2915, 465, "reports")
    add_box("CHECKINS", 2915, 680, 164, 50, "strong", "CHECKINS")
    add_attr("CHECKINS", "id", 2785, 775, key_kind="pk")
    add_attr("CHECKINS", "focus", 2915, 775)
    add_attr("CHECKINS", "stress", 3045, 775)
    add_attr("CHECKINS", "energy", 2790, 845)
    add_attr("CHECKINS", "note", 2915, 845)
    add_attr("CHECKINS", "recorded_at", 3045, 845)

    # 8. DEVICES
    add_rel("rel_pairs", 3470, 465, "pairs")
    add_box("DEVICES", 3470, 680, 158, 50, "strong", "DEVICES")
    add_attr("DEVICES", "id", 3270, 580, key_kind="pk")
    add_attr("DEVICES", "label", 3270, 648)
    add_attr("DEVICES", "tracking_enabled", 3245, 718)
    add_attr("DEVICES", "consent_epoch", 3260, 788, derived=True)
    add_attr("DEVICES", "token_hash", 3670, 600, uk=True)
    add_attr("DEVICES", "expires_at", 3670, 675)
    add_attr("DEVICES", "revoked_at", 3670, 750)

    # CONSENT_EVENTS (Weak Entity under DEVICES)
    add_rel("rel_audits_dev", 3470, 960, "audits", identifying=True)
    add_box("CONSENT_EVENTS", 3470, 1180, 200, 54, "weak", "CONSENT_EVENTS")
    add_attr("CONSENT_EVENTS", "id", 3280, 1140, key_kind="partial")
    add_attr("CONSENT_EVENTS", "granted", 3280, 1215)
    add_attr("CONSENT_EVENTS", "epoch", 3470, 1280)
    add_attr("CONSENT_EVENTS", "policy_version", 3665, 1140)
    add_attr("CONSENT_EVENTS", "effective_at", 3665, 1215)

    # ------------------------------------------------------------------
    # TIER 3: TASKS Hub, PROJECTS->groups, PLAN_TASKS [M:N], TASK_STATUSES
    # ------------------------------------------------------------------
    add_rel("rel_groups", 1545, 970, "groups")
    add_box("PLAN_TASKS", 2245, 1000, 198, 72, "assoc", "PLAN_TASKS")
    add_attr("PLAN_TASKS", "position", 2460, 965)
    add_attr("PLAN_TASKS", "planned_minutes", 2480, 1035)

    add_box("TASKS", 1880, 1360, 180, 52, "strong", "TASKS")
    add_attr("TASKS", "id", 1740, 1220, key_kind="pk")
    add_attr("TASKS", "title", 1700, 1280)
    add_attr("TASKS", "estimated_minutes", 2105, 1225)
    add_attr("TASKS", "due_at", 2135, 1288)
    add_attr("TASKS", "version", 2065, 1442)
    add_attr("TASKS", "created_at", 2190, 1500)
    add_attr("TASKS", "first_started_at", 1625, 1455)
    add_attr("TASKS", "completed_at", 1690, 1515)

    add_rel("rel_parent_of", 1455, 1360, "parent_of", sublabel="depth <= 1")
    add_rel("rel_classifies", 2380, 1360, "classifies")

    add_box("TASK_STATUSES", 2810, 1360, 180, 50, "lookup", "TASK_STATUSES")
    add_attr("TASK_STATUSES", "code", 2720, 1225, key_kind="pk")
    add_attr("TASK_STATUSES", "label", 2905, 1225)
    add_attr("TASK_STATUSES", "is_terminal", 3020, 1295)
    add_attr("TASK_STATUSES", "sort_order", 3025, 1370, uk=True)

    # ------------------------------------------------------------------
    # TIER 4 & 5: Focus/Segments, Checkpoints, Events/Outbox, Lookup Types
    # ------------------------------------------------------------------
    # Focus Sessions & Work Segments
    add_rel("rel_receives", 1260, 1680, "receives")
    add_box("FOCUS_SESSIONS", 1260, 1920, 188, 50, "strong", "FOCUS_SESSIONS")
    add_attr("FOCUS_SESSIONS", "id", 1045, 1835, key_kind="pk")
    add_attr("FOCUS_SESSIONS", "planned_seconds", 1015, 1915)
    add_attr("FOCUS_SESSIONS", "status", 1055, 1995)
    add_attr("FOCUS_SESSIONS", "start_request_key", 1485, 1835, uk=True)
    add_attr("FOCUS_SESSIONS", "started_at", 1485, 1915)
    add_attr("FOCUS_SESSIONS", "ended_at", 1485, 1995)

    add_rel("rel_measures", 1260, 2140, "measures", identifying=True)
    add_box("WORK_SEGMENTS", 1260, 2345, 200, 54, "weak", "WORK_SEGMENTS")
    add_attr("WORK_SEGMENTS", "id", 1055, 2290, key_kind="partial")
    add_attr("WORK_SEGMENTS", "started_at", 1045, 2375)
    add_attr("WORK_SEGMENTS", "ended_at", 1260, 2465)
    add_attr("WORK_SEGMENTS", "duration_seconds", 1490, 2345, derived=True)

    # Task Checkpoints
    add_rel("rel_resumes", 1880, 1680, "resumes_from")
    add_box("TASK_CHECKPOINTS", 1880, 1920, 194, 50, "strong", "TASK_CHECKPOINTS")
    add_attr("TASK_CHECKPOINTS", "id", 1755, 2040, key_kind="pk")
    add_attr("TASK_CHECKPOINTS", "resume_note", 1880, 2115)
    add_attr("TASK_CHECKPOINTS", "created_at", 2005, 2040)

    # Task Events & Lookup Relationships
    add_rel("rel_logs", 2245, 1680, "logs")
    add_rel("rel_records_old", 2575, 1650, "records_old")
    add_rel("rel_records_new", 2885, 1650, "records_new")

    add_box("TASK_EVENTS", 2645, 1940, 174, 50, "strong", "TASK_EVENTS")
    add_attr("TASK_EVENTS", "id", 2425, 1898, key_kind="pk")
    add_attr("TASK_EVENTS", "occurred_at", 2425, 1972)

    add_rel("rel_cat_events", 2895, 1940, "categorizes")
    add_box("TASK_EVENT_TYPES", 3165, 2155, 194, 50, "lookup", "TASK_EVENT_TYPES")
    add_attr("TASK_EVENT_TYPES", "code", 3365, 2110, key_kind="pk")
    add_attr("TASK_EVENT_TYPES", "description", 3380, 2190)

    add_rel("rel_dispatches", 2645, 2155, "dispatches")
    add_rel("rel_cat_outbox", 2895, 2365, "categorizes")
    add_box("OUTBOX_EVENTS", 2645, 2365, 182, 50, "strong", "OUTBOX_EVENTS")
    add_attr("OUTBOX_EVENTS", "id", 2420, 2295, key_kind="pk")
    add_attr("OUTBOX_EVENTS", "payload", 2395, 2375)
    add_attr("OUTBOX_EVENTS", "processed_at", 2535, 2468)
    add_attr("OUTBOX_EVENTS", "attempts", 2745, 2468)

    # Legend & Scope box in bottom-left
    add_box("LEGEND", 465, 2050, 840, 740, "legend", "Chen Notation Legend & Schema Mapping")

    # ------------------------------------------------------------------
    # CONNECTORS (clean bus & corridor routing)
    # ------------------------------------------------------------------
    # Bus from USERS bottom (1750, 280) to horizontal trunk y=342, dropping to Tier-2 diamonds (y=431)
    # Using individual clean orthogonal routes from distinct bottom anchors on USERS so zero parallel overlap!
    bus_targets = [
        ("rel_authenticates", 1685, 315, "1", "N", True, (14, -4), (-16, -12)),
        ("rel_audits_auth", 1702, 330, "1", "N", False, (14, -4), (-16, -12)),
        ("rel_configures", 1719, 345, "1", "1", True, (14, -4), (-16, -12)),
        ("rel_owns_proj", 1736, 360, "1", "N", True, (14, -4), (-16, -12)),
        ("rel_owns_task", 1753, 375, "1", "N", True, (14, -4), (-16, -12)),
        ("rel_freezes", 1770, 360, "1", "N", True, (14, -4), (-16, -12)),
        ("rel_reports", 1787, 345, "1", "N", True, (14, -4), (-16, -12)),
        ("rel_pairs", 1804, 330, "1", "N", True, (14, -4), (-16, -12)),
    ]
    for rel_id, u_ax, y_bus, c_src, c_dst, tot_dst, off_s, off_d in bus_targets:
        rel = rels[rel_id]
        u_bottom = boxes["USERS"].cy + boxes["USERS"].h / 2
        rel_top = rel.cy - rel.ry
        color = PALETTE["edge_weak"] if rel.identifying else PALETTE["edge"]
        if rel_id == "rel_owns_task":
            # Straight down from USERS bottom via distinct trunk to rel_owns_task
            pts = [(u_ax, u_bottom), (u_ax, y_bus), (rel.cx, y_bus), (rel.cx, rel_top)]
        else:
            pts = [(u_ax, u_bottom), (u_ax, y_bus), (rel.cx, y_bus), (rel.cx, rel_top)]
        conns.append(
            Connector(
                src_id="USERS",
                dst_id=rel_id,
                points=[(rel.cx, rel_top), (rel.cx, y_bus), (u_ax, y_bus), (u_ax, u_bottom)],
                card_src=None,
                card_dst=c_src,
                total_src=False,
                total_dst=False,
                color=color,
                card_dst_offset=(-20 if rel.cx > 1750 else 18, 22),
            )
        )
        # Wait: let's keep a single card label at the diamond->entity side AND USERS->diamond side:
        # Actually, above we put card_dst near USERS; instead put `1` just above the diamond (`rel.cx, rel_top - 14`) so every `1` is readable right at each relationship!
        conns[-1].card_dst = None
        conns[-1].card_src = c_src
        conns[-1].card_src_offset = (-18, -12)

        # Tier-2 diamond -> child entity
        ent_id = {
            "rel_authenticates": "AUTH_SESSIONS",
            "rel_audits_auth": "AUTH_EVENTS",
            "rel_configures": "USER_PREFERENCES",
            "rel_owns_proj": "PROJECTS",
            "rel_owns_task": "TASKS",
            "rel_freezes": "DAILY_PLANS",
            "rel_reports": "CHECKINS",
            "rel_pairs": "DEVICES",
        }[rel_id]
        ent = boxes[ent_id]
        conns.append(
            Connector(
                src_id=rel_id,
                dst_id=ent_id,
                points=[(rel.cx, rel.cy + rel.ry), (ent.cx, ent.cy - ent.h / 2)],
                card_dst=c_dst,
                total_dst=tot_dst,
                color=color,
                card_dst_offset=(-18, -22),
            )
        )

    # Note: PROJECTS -> groups -> TASKS
    conns.append(
        Connector(
            src_id="PROJECTS",
            dst_id="rel_groups",
            points=[(1545, 705), (1545, 936)],
            card_src="1",
            total_src=False,
            card_src_offset=(18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_groups",
            dst_id="TASKS",
            points=[(1545, 1004), (1545, 1150), (1822, 1150), (1822, 1334)],
            card_dst="N",
            total_dst=False,
            card_dst_offset=(-18, -24),
        )
    )

    # DAILY_PLANS -- PLAN_TASKS -- TASKS
    conns.append(
        Connector(
            src_id="DAILY_PLANS",
            dst_id="PLAN_TASKS",
            points=[(2340, 705), (2340, 880), (2245, 880), (2245, 964)],
            card_src="M",
            total_src=False,
            color=PALETTE["edge_assoc"],
            card_src_offset=(-18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="PLAN_TASKS",
            dst_id="TASKS",
            points=[(2245, 1036), (2245, 1150), (1940, 1150), (1940, 1334)],
            card_dst="N",
            total_dst=False,
            color=PALETTE["edge_assoc"],
            card_dst_offset=(18, -24),
        )
    )

    # TASKS recursive parent_of (1:N unary)
    conns.append(
        Connector(
            src_id="TASKS",
            dst_id="rel_parent_of",
            points=[(1790, 1348), (1590, 1348), (1590, 1298), (1455, 1298), (1455, 1326)],
            card_src="1",
            role_src="parent",
            total_src=False,
            card_src_offset=(-24, -14),
        )
    )
    conns.append(
        Connector(
            src_id="rel_parent_of",
            dst_id="TASKS",
            points=[(1455, 1394), (1455, 1418), (1590, 1418), (1590, 1372), (1790, 1372)],
            card_dst="N",
            role_dst="subtask",
            total_dst=False,
            card_dst_offset=(-24, 18),
        )
    )

    # TASK_STATUSES -- classifies == TASKS
    conns.append(
        Connector(
            src_id="TASK_STATUSES",
            dst_id="rel_classifies",
            points=[(2720, 1360), (rels["rel_classifies"].cx + rels["rel_classifies"].rx, 1360)],
            card_src="1",
            total_src=False,
            card_src_offset=(-22, -16),
        )
    )
    conns.append(
        Connector(
            src_id="rel_classifies",
            dst_id="TASKS",
            points=[(rels["rel_classifies"].cx - rels["rel_classifies"].rx, 1360), (1970, 1360)],
            card_dst="N",
            total_dst=True,
            card_dst_offset=(22, -16),
        )
    )

    # DEVICES -- audits == CONSENT_EVENTS
    conns.append(
        Connector(
            src_id="DEVICES",
            dst_id="rel_audits_dev",
            points=[(3470, 705), (3470, 926)],
            card_src="1",
            total_src=False,
            color=PALETTE["edge_weak"],
            card_src_offset=(18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_audits_dev",
            dst_id="CONSENT_EVENTS",
            points=[(3470, 994), (3470, 1153)],
            card_dst="N",
            total_dst=True,
            color=PALETTE["edge_weak"],
            card_dst_offset=(18, -22),
        )
    )

    # TASKS -> receives == FOCUS_SESSIONS -> measures == WORK_SEGMENTS
    conns.append(
        Connector(
            src_id="TASKS",
            dst_id="rel_receives",
            points=[(1825, 1386), (1825, 1580), (1260, 1580), (1260, 1646)],
            card_src="1",
            total_src=False,
            card_src_offset=(-18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_receives",
            dst_id="FOCUS_SESSIONS",
            points=[(1260, 1714), (1260, 1895)],
            card_dst="N",
            total_dst=True,
            card_dst_offset=(18, -22),
        )
    )
    conns.append(
        Connector(
            src_id="FOCUS_SESSIONS",
            dst_id="rel_measures",
            points=[(1260, 1945), (1260, 2106)],
            card_src="1",
            total_src=False,
            color=PALETTE["edge_weak"],
            card_src_offset=(18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_measures",
            dst_id="WORK_SEGMENTS",
            points=[(1260, 2174), (1260, 2318)],
            card_dst="N",
            total_dst=True,
            color=PALETTE["edge_weak"],
            card_dst_offset=(18, -22),
        )
    )

    # TASKS -> resumes_from == TASK_CHECKPOINTS
    conns.append(
        Connector(
            src_id="TASKS",
            dst_id="rel_resumes",
            points=[(1880, 1386), (1880, 1646)],
            card_src="1",
            total_src=False,
            card_src_offset=(18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_resumes",
            dst_id="TASK_CHECKPOINTS",
            points=[(1880, 1714), (1880, 1895)],
            card_dst="N",
            total_dst=True,
            card_dst_offset=(18, -22),
        )
    )

    # TASKS -> logs == TASK_EVENTS
    conns.append(
        Connector(
            src_id="TASKS",
            dst_id="rel_logs",
            points=[(1945, 1386), (1945, 1580), (2245, 1580), (2245, 1646)],
            card_src="1",
            total_src=False,
            card_src_offset=(18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_logs",
            dst_id="TASK_EVENTS",
            points=[(2245, 1714), (2245, 1805), (2585, 1805), (2585, 1915)],
            card_dst="N",
            total_dst=True,
            card_dst_offset=(-20, -22),
        )
    )

    # TASK_STATUSES -> records_old / records_new -> TASK_EVENTS
    conns.append(
        Connector(
            src_id="TASK_STATUSES",
            dst_id="rel_records_old",
            points=[(2770, 1385), (2770, 1515), (2575, 1515), (2575, 1616)],
            card_src="1",
            total_src=False,
            card_src_offset=(-18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_records_old",
            dst_id="TASK_EVENTS",
            points=[(2575, 1684), (2575, 1765), (2645, 1765), (2645, 1915)],
            card_dst="N",
            total_dst=False,
            card_dst_offset=(18, -22),
        )
    )
    conns.append(
        Connector(
            src_id="TASK_STATUSES",
            dst_id="rel_records_new",
            points=[(2855, 1385), (2855, 1515), (2885, 1515), (2885, 1616)],
            card_src="1",
            total_src=False,
            card_src_offset=(18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_records_new",
            dst_id="TASK_EVENTS",
            points=[(2885, 1684), (2885, 1785), (2705, 1785), (2705, 1915)],
            card_dst="N",
            total_dst=False,
            card_dst_offset=(18, -22),
        )
    )

    # TASK_EVENTS -> dispatches -> OUTBOX_EVENTS
    conns.append(
        Connector(
            src_id="TASK_EVENTS",
            dst_id="rel_dispatches",
            points=[(2645, 1965), (2645, 2121)],
            card_src="1",
            total_src=False,
            card_src_offset=(18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_dispatches",
            dst_id="OUTBOX_EVENTS",
            points=[(2645, 2189), (2645, 2340)],
            card_dst="N",
            total_dst=False,
            card_dst_offset=(18, -22),
        )
    )

    # TASK_EVENT_TYPES -> categorizes == TASK_EVENTS & OUTBOX_EVENTS
    conns.append(
        Connector(
            src_id="TASK_EVENT_TYPES",
            dst_id="rel_cat_events",
            points=[(3165, 2130), (3165, 1940), (2980, 1940)],
            card_src="1",
            total_src=False,
            card_src_offset=(-18, -20),
        )
    )
    conns.append(
        Connector(
            src_id="rel_cat_events",
            dst_id="TASK_EVENTS",
            points=[(rels["rel_cat_events"].cx - rels["rel_cat_events"].rx, 1940), (2732, 1940)],
            card_dst="N",
            total_dst=True,
            card_dst_offset=(22, -16),
        )
    )
    conns.append(
        Connector(
            src_id="TASK_EVENT_TYPES",
            dst_id="rel_cat_outbox",
            points=[(3165, 2180), (3165, 2365), (2980, 2365)],
            card_src="1",
            total_src=False,
            card_src_offset=(-18, 22),
        )
    )
    conns.append(
        Connector(
            src_id="rel_cat_outbox",
            dst_id="OUTBOX_EVENTS",
            points=[(rels["rel_cat_outbox"].cx - rels["rel_cat_outbox"].rx, 2365), (2736, 2365)],
            card_dst="N",
            total_dst=True,
            card_dst_offset=(22, -16),
        )
    )

    return boxes, rels, attrs, conns


def check_collisions(
    boxes: Dict[str, BoxNode],
    rels: Dict[str, RelNode],
    attrs: List[AttrNode],
    conns: List[Connector],
) -> None:
    all_nodes: List[Tuple[str, Tuple[float, float, float, float]]] = []
    for b in boxes.values():
        all_nodes.append((b.node_id, b.bbox()))
    for r in rels.values():
        all_nodes.append((r.node_id, r.bbox()))
    for a in attrs:
        all_nodes.append((a.node_id, a.bbox()))

    errors: List[str] = []
    margin = 4.0
    for i in range(len(all_nodes)):
        id1, (ax1, ay1, ax2, ay2) = all_nodes[i]
        for j in range(i + 1, len(all_nodes)):
            id2, (bx1, by1, bx2, by2) = all_nodes[j]
            if (ax1 - margin < bx2 and ax2 + margin > bx1 and ay1 - margin < by2 and ay2 + margin > by1):
                errors.append(f"Node overlap: {id1} {all_nodes[i][1]} <-> {id2} {all_nodes[j][1]}")

    # Check connectors against non-endpoint nodes (excluding endpoints src_id/dst_id)
    node_map = dict(all_nodes)
    for c in conns:
        for k in range(len(c.points) - 1):
            p1, p2 = c.points[k], c.points[k + 1]
            for nid, box in node_map.items():
                if nid in (c.src_id, c.dst_id):
                    continue
                if seg_intersects_bbox(p1, p2, box, pad=1.0):
                    errors.append(f"Connector {c.src_id}->{c.dst_id} seg {p1}->{p2} hits {nid} {box}")

    if errors:
        for e in errors:
            print("ERROR:", e, file=sys.stderr)
        raise SystemExit(f"Collision check failed with {len(errors)} issue(s).")


def render_svg(
    boxes: Dict[str, BoxNode],
    rels: Dict[str, RelNode],
    attrs: List[AttrNode],
    conns: List[Connector],
) -> str:
    out: List[str] = []
    out.append(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{CANVAS_W}" height="{CANVAS_H}" '
        f'viewBox="0 0 {CANVAS_W} {CANVAS_H}" font-family="{FONT_FAMILY}">'
    )
    out.append(f'<rect x="0" y="0" width="{CANVAS_W}" height="{CANVAS_H}" fill="{PALETTE["bg"]}" />')

    # Header banner
    out.append(
        f'<text x="{CANVAS_W / 2:.0f}" y="58" text-anchor="middle" font-size="34" font-weight="700" '
        f'fill="{PALETTE["title"]}">Steady — Conceptual ER Diagram (Chen Notation) · 20 PostgreSQL 17 Entities</text>'
    )
    out.append(
        f'<text x="{CANVAS_W / 2:.0f}" y="94" text-anchor="middle" font-size="16" font-weight="500" '
        f'fill="{PALETTE["subtitle"]}">Derived from db/001_schema.sql &amp; db/002_integrity_hardening.sql · '
        f'Weak entities, associative M:N relation, derived attributes, total/partial participation &amp; non-FK attributes</text>'
    )

    # Layer 1: Attribute connector lines
    for a in attrs:
        owner = boxes[a.owner_id]
        p_owner = boundary_point(owner, (a.cx, a.cy))
        p_attr = ellipse_boundary_point(a, (owner.cx, owner.cy))
        out.append(
            f'<line x1="{p_owner[0]:.1f}" y1="{p_owner[1]:.1f}" x2="{p_attr[0]:.1f}" y2="{p_attr[1]:.1f}" '
            f'stroke="{PALETTE["attr_edge"]}" stroke-width="1.6" />'
        )

    # Layer 2: Relationship connectors (single or double line for total participation)
    for c in conns:
        pts_str = " ".join(f"{x:.1f},{y:.1f}" for x, y in c.points)
        is_total = c.total_src or c.total_dst
        if is_total:
            out.append(
                f'<polyline points="{pts_str}" fill="none" stroke="{c.color}" stroke-width="6.4" '
                f'stroke-linejoin="miter" stroke-linecap="butt" />'
            )
            out.append(
                f'<polyline points="{pts_str}" fill="none" stroke="{PALETTE["bg"]}" stroke-width="2.4" '
                f'stroke-linejoin="miter" stroke-linecap="square" />'
            )
        else:
            out.append(
                f'<polyline points="{pts_str}" fill="none" stroke="{c.color}" stroke-width="2.0" '
                f'stroke-linejoin="round" stroke-linecap="round" />'
            )

        # Cardinality & optional role labels with white halo
        def draw_label(anchor: Tuple[float, float], off: Tuple[float, float], text: str, role: Optional[str]):
            tx = anchor[0] + off[0]
            ty = anchor[1] + off[1]
            out.append(
                f'<rect x="{tx - 11:.1f}" y="{ty - 13:.1f}" width="22" height="19" rx="4" '
                f'fill="{PALETTE["card_bg"]}" opacity="0.92" />'
            )
            out.append(
                f'<text x="{tx:.1f}" y="{ty + 1:.1f}" text-anchor="middle" font-size="15" font-weight="700" '
                f'fill="{PALETTE["card_text"]}">{escape(text)}</text>'
            )
            if role:
                ry = ty - 18 if off[1] < 0 else ty + 20
                out.append(
                    f'<rect x="{tx - 28:.1f}" y="{ry - 12:.1f}" width="56" height="16" rx="3" '
                    f'fill="{PALETTE["card_bg"]}" opacity="0.92" />'
                )
                out.append(
                    f'<text x="{tx:.1f}" y="{ry:.1f}" text-anchor="middle" font-size="12" font-style="italic" '
                    f'fill="{PALETTE["subtitle"]}">({escape(role)})</text>'
                )

        if c.card_src:
            draw_label(c.points[0], c.card_src_offset, c.card_src, c.role_src)
        if c.card_dst:
            draw_label(c.points[-1], c.card_dst_offset, c.card_dst, c.role_dst)

    # Layer 3: Boxes (entities, associative, legend)
    for b in boxes.values():
        x = b.cx - b.w / 2
        y = b.cy - b.h / 2
        if b.kind == "legend":
            out.extend(render_legend_box(b))
            continue

        if b.kind == "weak":
            fill, stroke = PALETTE["weak_fill"], PALETTE["weak_stroke"]
            out.append(
                f'<rect x="{x:.1f}" y="{y:.1f}" width="{b.w:.1f}" height="{b.h:.1f}" rx="4" '
                f'fill="{fill}" stroke="{stroke}" stroke-width="2.2" />'
            )
            out.append(
                f'<rect x="{x + 5:.1f}" y="{y + 5:.1f}" width="{b.w - 10:.1f}" height="{b.h - 10:.1f}" rx="2" '
                f'fill="none" stroke="{stroke}" stroke-width="1.6" />'
            )
        elif b.kind == "assoc":
            fill, stroke = PALETTE["assoc_fill"], PALETTE["assoc_stroke"]
            out.append(
                f'<rect x="{x:.1f}" y="{y:.1f}" width="{b.w:.1f}" height="{b.h:.1f}" rx="4" '
                f'fill="{fill}" stroke="{stroke}" stroke-width="2.2" />'
            )
            pts = (
                f"{b.cx:.1f},{y + 3:.1f} {x + b.w - 3:.1f},{b.cy:.1f} "
                f"{b.cx:.1f},{y + b.h - 3:.1f} {x + 3:.1f},{b.cy:.1f}"
            )
            out.append(
                f'<polygon points="{pts}" fill="#fef3c7" stroke="{stroke}" stroke-width="1.8" />'
            )
        elif b.kind == "lookup":
            fill, stroke = PALETTE["lookup_fill"], PALETTE["lookup_stroke"]
            out.append(
                f'<rect x="{x:.1f}" y="{y:.1f}" width="{b.w:.1f}" height="{b.h:.1f}" rx="4" '
                f'fill="{fill}" stroke="{stroke}" stroke-width="2.2" />'
            )
        else:
            fill, stroke = PALETTE["strong_fill"], PALETTE["strong_stroke"]
            out.append(
                f'<rect x="{x:.1f}" y="{y:.1f}" width="{b.w:.1f}" height="{b.h:.1f}" rx="4" '
                f'fill="{fill}" stroke="{stroke}" stroke-width="2.2" />'
            )

        if b.kind == "weak" and b.sublabel:
            out.append(
                f'<text x="{b.cx:.1f}" y="{b.cy - 3:.1f}" text-anchor="middle" font-size="14" font-weight="700" '
                f'fill="{PALETTE["title"]}">{escape(b.label)}</text>'
            )
            out.append(
                f'<text x="{b.cx:.1f}" y="{b.cy + 14:.1f}" text-anchor="middle" font-size="11" '
                f'font-style="italic" fill="{PALETTE["note_text"]}">{escape(b.sublabel)}</text>'
            )
        else:
            out.append(
                f'<text x="{b.cx:.1f}" y="{b.cy + 5:.1f}" text-anchor="middle" font-size="14" font-weight="700" '
                f'fill="{PALETTE["title"]}">{escape(b.label)}</text>'
            )
            if b.sublabel:
                out.append(
                    f'<text x="{b.cx:.1f}" y="{y + b.h + 18:.1f}" text-anchor="middle" font-size="11.5" '
                    f'font-style="italic" fill="{PALETTE["note_text"]}">{escape(b.sublabel)}</text>'
                )

    # Layer 4: Diamonds (relationships & identifying relationships)
    for r in rels.values():
        pts = (
            f"{r.cx:.1f},{r.cy - r.ry:.1f} {r.cx + r.rx:.1f},{r.cy:.1f} "
            f"{r.cx:.1f},{r.cy + r.ry:.1f} {r.cx - r.rx:.1f},{r.cy:.1f}"
        )
        if r.identifying:
            fill, stroke = PALETTE["weak_rel_fill"], PALETTE["weak_rel_stroke"]
            out.append(f'<polygon points="{pts}" fill="{fill}" stroke="{stroke}" stroke-width="2.0" />')
            irx, iry = r.rx - 7.5, r.ry - 5.0
            ipts = (
                f"{r.cx:.1f},{r.cy - iry:.1f} {r.cx + irx:.1f},{r.cy:.1f} "
                f"{r.cx:.1f},{r.cy + iry:.1f} {r.cx - irx:.1f},{r.cy:.1f}"
            )
            out.append(f'<polygon points="{ipts}" fill="none" stroke="{stroke}" stroke-width="1.5" />')
        else:
            fill, stroke = PALETTE["rel_fill"], PALETTE["rel_stroke"]
            out.append(f'<polygon points="{pts}" fill="{fill}" stroke="{stroke}" stroke-width="2.0" />')

        out.append(
            f'<text x="{r.cx:.1f}" y="{r.cy + 4.5:.1f}" text-anchor="middle" font-size="13" font-weight="600" '
            f'fill="{PALETTE["title"]}">{escape(r.label)}</text>'
        )
        if r.sublabel:
            out.append(
                f'<text x="{r.cx - r.rx - 10:.1f}" y="{r.cy + 4:.1f}" text-anchor="end" font-size="12" '
                f'font-weight="600" font-style="italic" fill="{PALETTE["rel_stroke"]}">[{escape(r.sublabel)}]</text>'
            )

    # Layer 5: Attribute Ovals
    for a in attrs:
        fill = PALETTE["attr_derived_fill"] if a.derived else PALETTE["attr_fill"]
        stroke = PALETTE["attr_derived_stroke"] if a.derived else PALETTE["attr_stroke"]
        dash = ' stroke-dasharray="5,3"' if a.derived else ""
        out.append(
            f'<ellipse cx="{a.cx:.1f}" cy="{a.cy:.1f}" rx="{a.rx:.1f}" ry="{a.ry:.1f}" '
            f'fill="{fill}" stroke="{stroke}" stroke-width="1.6"{dash} />'
        )
        text = f"{a.label} {{UK}}" if a.uk else a.label
        weight = "700" if a.key_kind != "none" else "500"
        dec = ' text-decoration="underline"' if a.key_kind == "pk" else ""
        out.append(
            f'<text x="{a.cx:.1f}" y="{a.cy + 4.5:.1f}" text-anchor="middle" font-size="12.5" '
            f'font-weight="{weight}"{dec} fill="{PALETTE["title"]}">{escape(text)}</text>'
        )
        if a.key_kind == "partial":
            uw = max(14.0, len(text) * 7.5)
            out.append(
                f'<line x1="{a.cx - uw / 2:.1f}" y1="{a.cy + 8.5:.1f}" x2="{a.cx + uw / 2:.1f}" y2="{a.cy + 8.5:.1f}" '
                f'stroke="{PALETTE["title"]}" stroke-width="1.4" stroke-dasharray="4,3" />'
            )

    out.append("</svg>\n")
    return "\n".join(out)


def render_legend_box(b: BoxNode) -> List[str]:
    x = b.cx - b.w / 2
    y = b.cy - b.h / 2
    out = [
        f'<rect x="{x:.1f}" y="{y:.1f}" width="{b.w:.1f}" height="{b.h:.1f}" rx="10" '
        f'fill="{PALETTE["legend_bg"]}" stroke="{PALETTE["legend_stroke"]}" stroke-width="2" />',
        f'<text x="{x + 28:.1f}" y="{y + 40:.1f}" font-size="20" font-weight="700" '
        f'fill="{PALETTE["title"]}">Chen Notation Legend &amp; Implementation Notes</text>',
        f'<line x1="{x + 28:.1f}" y1="{y + 56:.1f}" x2="{x + b.w - 28:.1f}" y2="{y + 56:.1f}" '
        f'stroke="{PALETTE["legend_stroke"]}" stroke-width="1.5" />',
    ]

    sym_x = x + 98
    txt_x = x + 190
    row_y = y + 98
    step = 62

    # 1. Strong entity
    out.append(
        f'<rect x="{sym_x - 62:.1f}" y="{row_y - 18:.1f}" width="124" height="36" rx="3" '
        f'fill="{PALETTE["strong_fill"]}" stroke="{PALETTE["strong_stroke"]}" stroke-width="2" />'
    )
    out.append(
        f'<text x="{sym_x:.1f}" y="{row_y + 5:.1f}" text-anchor="middle" font-size="12" font-weight="700" '
        f'fill="{PALETTE["title"]}">ENTITY</text>'
    )
    out.append(
        f'<text x="{txt_x:.1f}" y="{row_y + 5:.1f}" font-size="14" font-weight="600" fill="{PALETTE["title"]}">'
        f'Strong Entity (independent primary key; gray header = domain lookup / ledger)</text>'
    )

    # 2. Weak entity
    row_y += step
    out.append(
        f'<rect x="{sym_x - 62:.1f}" y="{row_y - 18:.1f}" width="124" height="36" rx="3" '
        f'fill="{PALETTE["weak_fill"]}" stroke="{PALETTE["weak_stroke"]}" stroke-width="2" />'
    )
    out.append(
        f'<rect x="{sym_x - 57:.1f}" y="{row_y - 13:.1f}" width="114" height="26" rx="2" '
        f'fill="none" stroke="{PALETTE["weak_stroke"]}" stroke-width="1.4" />'
    )
    out.append(
        f'<text x="{sym_x:.1f}" y="{row_y + 5:.1f}" text-anchor="middle" font-size="12" font-weight="700" '
        f'fill="{PALETTE["title"]}">WEAK</text>'
    )
    out.append(
        f'<text x="{txt_x:.1f}" y="{row_y + 5:.1f}" font-size="13.5" font-weight="600" fill="{PALETTE["title"]}">'
        f'Weak Entity (USER_PREFERENCES, WORK_SEGMENTS, CONSENT_EVENTS)</text>'
    )

    # 3. Relationship & Identifying Relationship
    row_y += step
    out.append(
        f'<polygon points="{sym_x:.1f},{row_y - 22:.1f} {sym_x + 56:.1f},{row_y:.1f} {sym_x:.1f},{row_y + 22:.1f} {sym_x - 56:.1f},{row_y:.1f}" '
        f'fill="{PALETTE["rel_fill"]}" stroke="{PALETTE["rel_stroke"]}" stroke-width="1.8" />'
    )
    out.append(
        f'<polygon points="{sym_x:.1f},{row_y - 16:.1f} {sym_x + 47:.1f},{row_y:.1f} {sym_x:.1f},{row_y + 16:.1f} {sym_x - 47:.1f},{row_y:.1f}" '
        f'fill="none" stroke="{PALETTE["rel_stroke"]}" stroke-width="1.3" />'
    )
    out.append(
        f'<text x="{sym_x:.1f}" y="{row_y + 4:.1f}" text-anchor="middle" font-size="11.5" font-weight="600" '
        f'fill="{PALETTE["title"]}">rel</text>'
    )
    out.append(
        f'<text x="{txt_x:.1f}" y="{row_y + 5:.1f}" font-size="13.5" font-weight="600" fill="{PALETTE["title"]}">'
        f'Single diamond = Relationship · Double diamond = Identifying Relationship</text>'
    )

    # 4. Associative Entity
    row_y += step
    out.append(
        f'<rect x="{sym_x - 62:.1f}" y="{row_y - 20:.1f}" width="124" height="40" rx="3" '
        f'fill="{PALETTE["assoc_fill"]}" stroke="{PALETTE["assoc_stroke"]}" stroke-width="2" />'
    )
    out.append(
        f'<polygon points="{sym_x:.1f},{row_y - 17:.1f} {sym_x + 59:.1f},{row_y:.1f} {sym_x:.1f},{row_y + 17:.1f} {sym_x - 59:.1f},{row_y:.1f}" '
        f'fill="#fef3c7" stroke="{PALETTE["assoc_stroke"]}" stroke-width="1.5" />'
    )
    out.append(
        f'<text x="{sym_x:.1f}" y="{row_y + 4:.1f}" text-anchor="middle" font-size="11.5" font-weight="700" '
        f'fill="{PALETTE["title"]}">PLAN_TASKS</text>'
    )
    out.append(
        f'<text x="{txt_x:.1f}" y="{row_y + 5:.1f}" font-size="13.5" font-weight="600" fill="{PALETTE["title"]}">'
        f'Associative Entity (M:N relationship with position &amp; planned_minutes)</text>'
    )

    # 5. Primary Key & Partial Key
    row_y += step
    out.append(
        f'<ellipse cx="{sym_x - 30:.1f}" cy="{row_y:.1f}" rx="34" ry="15" fill="#ffffff" stroke="{PALETTE["attr_stroke"]}" stroke-width="1.5" />'
    )
    out.append(
        f'<text x="{sym_x - 30:.1f}" y="{row_y + 4:.1f}" text-anchor="middle" font-size="12" font-weight="700" text-decoration="underline" '
        f'fill="{PALETTE["title"]}">id</text>'
    )
    out.append(
        f'<ellipse cx="{sym_x + 42:.1f}" cy="{row_y:.1f}" rx="34" ry="15" fill="#ffffff" stroke="{PALETTE["attr_stroke"]}" stroke-width="1.5" />'
    )
    out.append(
        f'<text x="{sym_x + 42:.1f}" y="{row_y + 4:.1f}" text-anchor="middle" font-size="12" font-weight="700" fill="{PALETTE["title"]}">id</text>'
    )
    out.append(
        f'<line x1="{sym_x + 31:.1f}" y1="{row_y + 8:.1f}" x2="{sym_x + 53:.1f}" y2="{row_y + 8:.1f}" '
        f'stroke="{PALETTE["title"]}" stroke-width="1.4" stroke-dasharray="3,2" />'
    )
    out.append(
        f'<text x="{txt_x:.1f}" y="{row_y + 5:.1f}" font-size="13.5" font-weight="600" fill="{PALETTE["title"]}">'
        f'Solid underline = Primary Key · Dashed underline = Partial Key · {{UK}} = Unique</text>'
    )

    # 6. Derived Attribute
    row_y += step
    out.append(
        f'<ellipse cx="{sym_x:.1f}" cy="{row_y:.1f}" rx="56" ry="16" fill="{PALETTE["attr_derived_fill"]}" '
        f'stroke="{PALETTE["attr_derived_stroke"]}" stroke-width="1.6" stroke-dasharray="5,3" />'
    )
    out.append(
        f'<text x="{sym_x:.1f}" y="{row_y + 4:.1f}" text-anchor="middle" font-size="12" font-weight="500" fill="{PALETTE["title"]}">derived</text>'
    )
    out.append(
        f'<text x="{txt_x:.1f}" y="{row_y + 5:.1f}" font-size="13.5" font-weight="600" fill="{PALETTE["title"]}">'
        f'Derived / Cached Attribute (duration_seconds col; consent_epoch cache)</text>'
    )

    # 7. Total vs Partial Participation
    row_y += step
    out.append(f'<line x1="{sym_x - 56:.1f}" y1="{row_y - 3:.1f}" x2="{sym_x - 6:.1f}" y2="{row_y - 3:.1f}" stroke="{PALETTE["edge"]}" stroke-width="2" />')
    out.append(f'<line x1="{sym_x - 56:.1f}" y1="{row_y + 2:.1f}" x2="{sym_x - 6:.1f}" y2="{row_y + 2:.1f}" stroke="{PALETTE["edge"]}" stroke-width="2" />')
    out.append(f'<line x1="{sym_x + 8:.1f}" y1="{row_y:.1f}" x2="{sym_x + 58:.1f}" y2="{row_y:.1f}" stroke="{PALETTE["edge"]}" stroke-width="2" />')
    out.append(
        f'<text x="{txt_x:.1f}" y="{row_y + 5:.1f}" font-size="13.5" font-weight="600" fill="{PALETTE["title"]}">'
        f'Double line = Total participation (mandatory) · Single line = Partial (optional)</text>'
    )

    # Bottom notes inside legend
    row_y += 58
    notes = [
        "PostgreSQL Relational Mapping Notes:",
        "1. Foreign keys (user_id, task_id, project_id, parent_task_id, plan_id, session_id, device_id,",
        "   task_event_id, status, event_type, old_status, new_status) are omitted as ovals per Chen rules.",
        "2. Physical enforcement adds composite (user_id, id) FKs for tenant isolation, GiST exclusion on",
        "   WORK_SEGMENTS, depth<=1 subtask triggers, immutable frozen DAILY_PLANS & append-only logs,",
        "   and MongoDB 8 telemetry collections (activity_events with 30d TTL & task_event_mirror).",
    ]
    for i, line in enumerate(notes):
        fw = "700" if i == 0 else "400"
        col = PALETTE["title"] if i == 0 else PALETTE["note_text"]
        out.append(
            f'<text x="{x + 30:.1f}" y="{row_y + i * 24:.1f}" font-size="13.5" font-weight="{fw}" '
            f'fill="{col}">{escape(line)}</text>'
        )

    return out


def main() -> None:
    boxes, rels, attrs, conns = build_diagram()
    check_collisions(boxes, rels, attrs, conns)
    svg = render_svg(boxes, rels, attrs, conns)
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out_path = os.path.join(root, "docs", "er-diagram-chen.svg")
    with open(out_path, "w", encoding="utf-8") as fh:
        fh.write(svg)
    print(f"Generated {out_path} ({len(boxes) - 1} entity/assoc/lookup nodes, {len(rels)} relationships, {len(attrs)} attributes, 0 collisions)")


if __name__ == "__main__":
    main()
