// Web Worker for client-side charter evaluation and graph exploration
// Supports requestId cancellation semantics and requestedWords table for server comparison.

function parseRuleLocal(line, letters) {
  const m = /^([A-Z][A-Z0-9]{0,11})\s*:\s*([A-Z]{1,12})\s*<-\s*(.+)$/.exec(
    line.trim(),
  );
  if (!m) throw new Error("Invalid rule: " + line);
  const [, id, head, body] = m;
  if (!letters.includes(head)) throw new Error("Unknown head: " + head);
  const terms =
    body.trim() === "TRUE" ? [] : body.split("&").map((t) => t.trim());
  const yes = [];
  const no = [];
  for (const t of terms) {
    const neg = t.startsWith("!");
    const name = neg ? t.slice(1) : t;
    if (!letters.includes(name)) throw new Error("Unknown letter: " + name);
    if (neg) no.push(name);
    else yes.push(name);
  }
  return { id, head, yes, no };
}

function fires(r, a) {
  return r.yes.every((x) => a.includes(x)) && r.no.every((x) => !a.includes(x));
}

function decodeFor(s, letters) {
  return letters.filter((_, i) => s[i] === "1");
}

function keyFor(a, letters) {
  return letters.map((l) => (a.includes(l) ? "1" : "0")).join("");
}

self.onmessage = (event) => {
  const { requestId, charter } = event.data;
  try {
    const rules = charter.rules.map((l) => parseRuleLocal(l, charter.letters));
    const fixed = [];
    const requestedWords = {};
    const total = 1 << charter.letters.length;
    for (let i = 0; i < total; i++) {
      const bits = i.toString(2).padStart(charter.letters.length, "0");
      const a = decodeFor(bits, charter.letters);
      const heads = new Set(
        rules.filter((r) => fires(r, a)).map((r) => r.head),
      );
      if (total <= 256) {
        requestedWords[bits] = keyFor([...heads], charter.letters);
      }
      const enabled = charter.letters.filter(
        (l) => heads.has(l) !== a.includes(l),
      );
      if (enabled.length === 0) {
        fixed.push(bits);
      }
    }
    self.postMessage({
      requestId,
      ok: true,
      fixed,
      requestedWords,
      ruleCount: rules.length,
    });
  } catch (err) {
    self.postMessage({ requestId, ok: false, error: err.message });
  }
};
