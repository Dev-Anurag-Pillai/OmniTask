// Dependency-free 5-field cron evaluator (minute hour day-of-month month day-of-week).

function parseField(field, min, max) {
  const allowed = new Set();
  for (const part of String(field).trim().split(",")) {
    const token = part.trim();
    if (!token) throw Error(`Empty cron token in field "${field}".`);

    const [rangePart, stepPart] = token.split("/");
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw Error(`Invalid cron step "${stepPart}".`);
    }

    let start, end;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [a, b] = rangePart.split("-").map(Number);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) {
        throw Error(`Invalid cron range "${rangePart}".`);
      }
      start = a;
      end = b;
    } else {
      const n = Number(rangePart);
      if (!Number.isInteger(n) || n < min || n > max) {
        throw Error(`Invalid cron value "${rangePart}".`);
      }
      start = n;
      end = stepPart ? max : n;
    }

    for (let v = start; v <= end; v += step) allowed.add(v);
  }
  return allowed;
}

function parseCron(expression) {
  const parts = String(expression || "").trim().split(/\s+/);
  if (parts.length !== 5) {
    throw Error("Cron expression must have exactly 5 fields: min hour dom month dow.");
  }
  const minutes = parseField(parts[0], 0, 59);
  const hours = parseField(parts[1], 0, 23);
  const dom = parseField(parts[2], 1, 31);
  const months = parseField(parts[3], 1, 12);
  const dow = parseField(parts[4], 0, 7);
  if (dow.has(7)) {
    dow.add(0);
    dow.delete(7);
  }
  return {
    minutes,
    hours,
    dom,
    months,
    dow,
    domWildcard: parts[2] === "*",
    dowWildcard: parts[4] === "*",
  };
}

function matchesCron(parsed, date) {
  if (!parsed.months.has(date.getMonth() + 1)) return false;
  if (!parsed.hours.has(date.getHours())) return false;
  if (!parsed.minutes.has(date.getMinutes())) return false;
  const domMatch = parsed.dom.has(date.getDate());
  const dowMatch = parsed.dow.has(date.getDay());
  if (!parsed.domWildcard && !parsed.dowWildcard) return domMatch || dowMatch;
  return domMatch && dowMatch;
}

function nextCronRun(expression, from = new Date()) {
  const parsed = parseCron(expression);
  const cursor = new Date(from.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  // Scan up to 1 year forward (527,040 minutes max).
  const limit = new Date(from.getTime() + 366 * 24 * 60 * 60 * 1000);
  while (cursor <= limit) {
    if (!parsed.months.has(cursor.getMonth() + 1)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (matchesCron(parsed, cursor)) return cursor.toISOString();
    if (!parsed.hours.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return null;
}

function computeNextRunAt(schedule, from = new Date()) {
  const cfg = schedule?.config || {};
  if (schedule?.type === "once") {
    const target = cfg.runAt ? new Date(cfg.runAt) : null;
    return target && !Number.isNaN(target.getTime()) && target > from
      ? target.toISOString()
      : null;
  }
  if (schedule?.type === "interval") {
    const ms = Math.max(1000, Number(cfg.intervalMs) || 60_000);
    return new Date(from.getTime() + ms).toISOString();
  }
  if (schedule?.type === "cron") {
    return nextCronRun(cfg.expression || "0 9 * * 1-5", from);
  }
  return null;
}

module.exports = { parseCron, nextCronRun, computeNextRunAt };
