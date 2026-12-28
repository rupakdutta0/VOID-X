"""Safe Local Multi-Step Workflow Compiler & Binder (OpenSky-inspired) for VOID-X v4.0.

Rules adapted from OpenSky's workflows.js:
- Strictly validates every step before execution starts (all-or-nothing batch check).
- Only permits explicit safe workflow actions (no shell injection via parameters).
- {{param}} placeholders may ONLY fill designated string fields (text, label,
  selector) and are NEVER interpreted as action names or syntax.
- Bounded step count (max 16 steps per macro) and string length limits.
"""

from __future__ import annotations

import copy
import re
from typing import Any

MAX_WORKFLOW_STEPS = 16
MAX_PARAM_LEN = 500
_PLACEHOLDER_RE = re.compile(r"^\{\{([a-z][a-z0-9_]{0,31})\}\}$")
_VALUE_FIELDS = ("text", "label", "selector")

WORKFLOW_ALLOWED_ACTIONS: frozenset[str] = frozenset(
    {
        "uia_click",
        "overlay_label",
        "click",
        "double_click",
        "right_click",
        "scroll",
        "type",
        "hotkey",
        "wait",
    }
)


def compile_workflow(steps: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[str]]:
    """Validate workflow steps and return (clean_steps, required_field_names)."""
    if not isinstance(steps, list) or not (1 <= len(steps) <= MAX_WORKFLOW_STEPS):
        raise ValueError(f"Workflow must have between 1 and {MAX_WORKFLOW_STEPS} steps.")

    clean_steps: list[dict[str, Any]] = []
    fields: list[str] = []
    seen_fields: set[str] = set()

    for idx, raw in enumerate(steps):
        if not isinstance(raw, dict):
            raise ValueError(f"Workflow step {idx + 1} must be an object.")
        act = str(raw.get("action", "")).strip()
        if act not in WORKFLOW_ALLOWED_ACTIONS:
            raise ValueError(
                f"Workflow step {idx + 1} action {act!r} is not permitted. "
                f"Allowed: {sorted(WORKFLOW_ALLOWED_ACTIONS)}"
            )
        step = copy.deepcopy(raw)
        step["action"] = act
        if act == "wait":
            sec = float(step.get("seconds", 0.4))
            if sec < 0 or sec > 30:
                raise ValueError(f"Workflow step {idx + 1} wait must be 0-30s.")
            step["seconds"] = sec
        for key, val in list(step.items()):
            if key == "action":
                continue
            if isinstance(val, str) and ("{{" in val or "}}" in val):
                match = _PLACEHOLDER_RE.match(val.strip())
                if not match or key not in _VALUE_FIELDS:
                    raise ValueError(
                        f"Workflow step {idx + 1}: placeholder '{val}' is only allowed "
                        f"as a full value in {_VALUE_FIELDS}."
                    )
                fname = match.group(1)
                if fname not in seen_fields:
                    seen_fields.add(fname)
                    fields.append(fname)
        clean_steps.append(step)

    return clean_steps, fields


def bind_workflow_inputs(
    steps: list[dict[str, Any]],
    inputs: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    """Compile and bind runtime parameters strictly into designated text fields."""
    compiled, required = compile_workflow(steps)
    provided = inputs or {}
    if not isinstance(provided, dict):
        raise ValueError("Workflow inputs must be a JSON object.")

    missing = [f for f in required if f not in provided]
    extra = [k for k in provided.keys() if k not in required]
    if missing:
        raise ValueError(f"Missing workflow input(s): {', '.join(missing)}")
    if extra:
        raise ValueError(f"Unexpected workflow input(s): {', '.join(extra)}")

    bound: list[dict[str, Any]] = []
    for step in compiled:
        copy_step = copy.deepcopy(step)
        for field_name in _VALUE_FIELDS:
            val = copy_step.get(field_name)
            if isinstance(val, str):
                match = _PLACEHOLDER_RE.match(val.strip())
                if match:
                    raw_val = provided[match.group(1)]
                    if not isinstance(raw_val, str) or not raw_val.strip() or len(raw_val) > MAX_PARAM_LEN:
                        raise ValueError(f"Invalid value for workflow input '{match.group(1)}'.")
                    copy_step[field_name] = raw_val
        bound.append(copy_step)
    return bound
