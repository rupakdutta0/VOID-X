// VOID-X v6.0.0 — Safe Local Workflow Store & Compiler (app/voidx-workflows.js)
// Max 16 steps, strict {{param}} binding, all-or-nothing Gatekeeper validation before Step 1.

const { ALLOWED_VOIDX_ACTIONS } = require("./prompts-defaults");
const { evaluateAction } = require("./gatekeeper");

const MAX_WORKFLOW_STEPS = 16;
const PARAM_TOKEN_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

function slugId(name) {
  return (
    String(name || "workflow")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "workflow"
  );
}

function bindStringStrict(template, params) {
  return String(template).replace(PARAM_TOKEN_RE, (_, key) => {
    if (!Object.hasOwn(params, key) || params[key] == null) {
      throw Error(`Missing required workflow parameter '{{${key}}}'.`);
    }
    const val = String(params[key]);
    if (/[#;&|`$<>]/.test(val)) {
      throw Error(`Unsafe characters rejected in workflow parameter '${key}'.`);
    }
    return val;
  });
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function bindDeep(value, params) {
  if (typeof value === "string") return bindStringStrict(value, params);
  if (Array.isArray(value)) return value.map((item) => bindDeep(item, params));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = bindDeep(v, params);
    }
    return out;
  }
  return value;
}

function validateWorkflowDef(workflow) {
  if (!workflow || typeof workflow !== "object") {
    throw Error("Workflow must be an object.");
  }
  const name = String(workflow.name || "").trim();
  if (!name) throw Error("Workflow name is required.");
  const steps = Array.isArray(workflow.steps) ? workflow.steps : [];
  if (!steps.length) throw Error("Workflow must have at least 1 step.");
  if (steps.length > MAX_WORKFLOW_STEPS) {
    throw Error(`Workflow exceeds max ${MAX_WORKFLOW_STEPS} steps.`);
  }
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (!s || typeof s !== "object") {
      throw Error(`Workflow step ${i + 1} is invalid.`);
    }
    const act = String(s.action || "").trim();
    if (!ALLOWED_VOIDX_ACTIONS.includes(act) || act === "run_workflow") {
      throw Error(`Workflow step ${i + 1} uses disallowed action '${act}'.`);
    }
  }
  return {
    id: String(workflow.id || "").trim() || slugId(name),
    name: name.slice(0, 80),
    description: String(workflow.description || "").trim().slice(0, 240),
    steps,
    updatedAt: new Date().toISOString(),
  };
}

// Compiles a workflow with strict {{param}} substitution AND runs Gatekeeper on ALL steps
// before Step 1 executes (all-or-nothing validation).
function compileWorkflow(workflow, params = {}, gateOpts = {}) {
  const cleanDef = validateWorkflowDef(workflow);
  const safeParams =
    params && typeof params === "object" && !Array.isArray(params) ? params : {};
  const compiledSteps = [];
  const approvalsNeeded = [];

  for (let i = 0; i < cleanDef.steps.length; i++) {
    const bound = bindDeep(cleanDef.steps[i], safeParams);
    const decision = evaluateAction(bound, gateOpts);
    if (decision.status === "BLOCK") {
      throw Error(
        `Workflow '${cleanDef.name}' blocked at step ${i + 1} (${bound.action}): ${decision.reason}`,
      );
    }
    if (decision.status === "REQUIRE_APPROVAL") {
      approvalsNeeded.push({ step: i + 1, action: bound.action, reason: decision.reason });
    }
    compiledSteps.push(bound);
  }

  return {
    id: cleanDef.id,
    name: cleanDef.name,
    steps: compiledSteps,
    approvalsNeeded,
  };
}

module.exports = {
  MAX_WORKFLOW_STEPS,
  validateWorkflowDef,
  compileWorkflow,
};
