// VOID-X — Strict Multi-Task Queue Parser (app/task-queue.js)
// Inspired by walidboulanouar/freefall tasks/queue.py (strictly additive, zero deps).
// Supports numbered/bulleted task lists and Markdown checklists (`- [ ]` / `- [x]`),
// plus an optional standalone `"keep going if one fails"` trailing line.
// Ordinary prose or headings like `"Steps:"` / `"In order:"` stay a SINGLE task.

const TASK_HEADING_RE = /^(?:do\s+these|tasks?|to[\s-]?dos?|checklist|queue)\s*:?$/i;
const KEEP_GOING_RE = /^(?:keep\s+going|continue)(?:\s+if\s+(?:one|a\s+task|any)\s+fails)?\.?$/i;
const CHECKLIST_RE = /^[-*+]\s+\[([ xX])\]\s+(.+)$/;
const NUMBERED_RE = /^(\d+)[.)]\s+(.+)$/;
const BULLET_RE = /^(?:[-*+•])\s+(.+)$/;

/**
 * Parse a user prompt into a sequential task list if and only if it is an
 * unambiguous multi-task list or Markdown checklist.
 * Returns { isList, tasks, completedSkipped, keepGoing }.
 */
function parseTaskList(rawInput) {
  const text = String(rawInput ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) {
    return { isList: false, tasks: [], completedSkipped: 0, keepGoing: false };
  }

  const rawLines = text.split("\n").map((l) => l.trimEnd());
  const nonEmpty = rawLines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) {
    return { isList: false, tasks: [], completedSkipped: 0, keepGoing: false };
  }

  let start = 0;
  let end = nonEmpty.length;
  let keepGoing = false;

  if (end > 1 && KEEP_GOING_RE.test(nonEmpty[end - 1].trim())) {
    keepGoing = true;
    end -= 1;
  }
  if (start < end && TASK_HEADING_RE.test(nonEmpty[start].trim())) {
    start += 1;
  }

  const body = nonEmpty.slice(start, end);
  if (!body.length) {
    return { isList: false, tasks: [text], completedSkipped: 0, keepGoing: false };
  }

  const checklistHits = [];
  let sawChecklist = false;
  let completedSkipped = 0;

  for (const line of body) {
    const trimmed = line.trim();
    const cm = trimmed.match(CHECKLIST_RE);
    if (cm) {
      sawChecklist = true;
      if (cm[1].toLowerCase() === "x") {
        completedSkipped += 1;
      } else {
        checklistHits.push(cm[2].trim());
      }
      continue;
    }
    // Non-checklist line breaks strict checklist mode
    sawChecklist = false;
    break;
  }

  if (sawChecklist && checklistHits.length + completedSkipped >= 1) {
    return {
      isList: true,
      tasks: checklistHits.filter(Boolean),
      completedSkipped,
      keepGoing,
    };
  }

  // Strict numbered or bulleted list requires >= 2 top-level items
  const tasks = [];
  let listCount = 0;
  let validList = true;

  for (const line of body) {
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    if (indent >= 2 && tasks.length > 0) {
      // Indented detail line belongs to the previous item
      const isDetailBullet = CHECKLIST_RE.test(trimmed) || BULLET_RE.test(trimmed) || NUMBERED_RE.test(trimmed);
      if (isDetailBullet) {
        tasks[tasks.length - 1] += `\n  ${trimmed}`;
        continue;
      }
      validList = false;
      break;
    }
    const nm = trimmed.match(NUMBERED_RE);
    const bm = !nm ? trimmed.match(BULLET_RE) : null;
    if (nm) {
      tasks.push(nm[2].trim());
      listCount += 1;
    } else if (bm) {
      tasks.push(bm[1].trim());
      listCount += 1;
    } else {
      validList = false;
      break;
    }
  }

  if (validList && listCount >= 2) {
    return {
      isList: true,
      tasks: tasks.filter(Boolean),
      completedSkipped: 0,
      keepGoing,
    };
  }

  return {
    isList: false,
    tasks: [text],
    completedSkipped: 0,
    keepGoing: false,
  };
}

/**
 * Execute a parsed task list sequentially with strict safety stop semantics:
 * always stops on abort/stop, denied approval, paused_sensitive, or ask_user.
 */
async function runSequentialTasks(tasks, runOne, { keepGoing = false, signal } = {}) {
  const results = [];
  let stoppedReason = "";

  for (let i = 0; i < tasks.length; i++) {
    if (signal?.aborted) {
      stoppedReason = "aborted";
      break;
    }
    const task = tasks[i];
    const res = await runOne(task, i, tasks.length);
    results.push({ index: i, task, ...res });

    if (
      res?.status === "aborted" ||
      res?.status === "denied" ||
      res?.status === "ask_user" ||
      res?.status === "paused_sensitive"
    ) {
      stoppedReason = res.status;
      break;
    }
    if (!res?.ok && !keepGoing) {
      stoppedReason = res?.status || "error";
      break;
    }
  }

  return {
    ok: results.length === tasks.length && results.every((r) => r.ok),
    total: tasks.length,
    completed: results.filter((r) => r.ok).length,
    stoppedReason,
    results,
  };
}

module.exports = {
  parseTaskList,
  runSequentialTasks,
};
