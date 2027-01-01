import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Provider, useDispatch, useSelector } from "react-redux";
import { configureStore, createSlice } from "@reduxjs/toolkit";
import {
  HashRouter,
  Routes,
  Route,
  NavLink,
  Navigate,
  useSearchParams,
} from "react-router-dom";
import {
  enqueue,
  markStatus,
  pending,
  saveSnapshot,
  loadSnapshot,
} from "./queue";
import "bootstrap/dist/css/bootstrap.min.css";
import "./style.css";

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

const desk = createSlice({
  name: "desk",
  initialState: {
    s: null,
    charter: null,
    events: [],
    notes: { rows: [], visible: [] },
    bulletins: {
      rows: [],
      highestStored: 0,
      highestContiguous: 0,
      oldestGap: null,
    },
  },
  reducers: {
    load: (state, action) => ({ ...state, ...action.payload }),
  },
});

const store = configureStore({ reducer: desk.reducer });

function Office() {
  const dispatch = useDispatch();
  const { s, charter, events, notes, bulletins } = useSelector((x) => x);
  const [searchParams, setSearchParams] = useSearchParams();

  const [role, setRole] = useState("clerk");
  const [password, setPassword] = useState("");
  const [id, setId] = useState(searchParams.get("hearing") || "quay");
  const [token, setToken] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [at, setAt] = useState(searchParams.get("at") || "");
  const [selectedLetter, setSelectedLetter] = useState(
    searchParams.get("letter") || "",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [newerCount, setNewerCount] = useState(0);

  // Desk controls
  const [start, setStart] = useState(0);
  const [adverse, setAdverse] = useState(false);
  const [findingNote, setFindingNote] = useState("");
  const [animIdx, setAnimIdx] = useState(0);
  const [playing, setPlaying] = useState(false);

  // Laboratory & Split Docket
  const [ids, setIds] = useState([]);
  const [result, setResult] = useState(null);
  const [planFull, setPlanFull] = useState(null);
  const [word, setWord] = useState("");
  const [proof, setProof] = useState(null);
  const [supportRes, setSupportRes] = useState(null);
  const [selectedState, setSelectedState] = useState("");
  const [forkAt, setForkAt] = useState("1");
  const [forkLetter, setForkLetter] = useState("");
  const [forkResult, setForkResult] = useState(null);
  const [splitTab, setSplitTab] = useState("official");

  // Editor
  const [editorText, setEditorText] = useState("");
  const [lastValidCharter, setLastValidCharter] = useState(null);
  const [rejectedEdit, setRejectedEdit] = useState(null);
  const [workerPreview, setWorkerPreview] = useState(null);
  const workerRef = useRef(null);
  const workerReqId = useRef(0);

  // Margins
  const [note, setNote] = useState("");
  const [queueRows, setQueueRows] = useState([]);

  // Appeal (Part D)
  const [prediction, setPrediction] = useState(null);
  const [predOld, setPredOld] = useState("");
  const [predNew, setPredNew] = useState("");
  const [predConclusion, setPredConclusion] = useState("");
  const [predReason, setPredReason] = useState("");

  const path = "api/hearing/" + id;

  function updateShareParams(next = {}) {
    const p = new URLSearchParams(searchParams);
    p.set("hearing", next.hearing ?? id);
    if ((next.at ?? at) !== "") p.set("at", next.at ?? at);
    else p.delete("at");
    if ((next.letter ?? selectedLetter) !== "")
      p.set("letter", next.letter ?? selectedLetter);
    else p.delete("letter");
    setSearchParams(p, { replace: true });
  }

  async function api(url, data) {
    const res = await fetch("/" + url, {
      method: data !== undefined ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: data !== undefined ? JSON.stringify(data) : undefined,
    });
    const json = await res.json();
    if (!res.ok) {
      const msg = Array.isArray(json.message)
        ? json.message.join("; ")
        : json.message || res.status;
      const err = new Error(msg);
      err.diagnostic = json.diagnostic;
      throw err;
    }
    return json;
  }

  async function task(fn) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    try {
      const [sRes, cRes, eRes, nRes, bRes] = await Promise.all([
        api(path + (at === "" ? "" : "?at=" + at)),
        api("api/charter"),
        api(path + "/events"),
        api(path + "/notes"),
        api(path + "/bulletins"),
      ]);
      dispatch(
        desk.actions.load({
          s: sRes,
          charter: cRes,
          events: eRes,
          notes: nRes,
          bulletins: bRes,
        }),
      );
      if (!editorText) {
        setEditorText(JSON.stringify(cRes, null, 2));
        setLastValidCharter(cRes);
      }
      if (at === "") setNewerCount(0);
      await saveSnapshot(`hearing:${id}`, {
        s: sRes,
        charter: cRes,
        events: eRes,
        notes: nRes,
        bulletins: bRes,
      });
    } catch (err) {
      if (!navigator.onLine) {
        const snap = await loadSnapshot(`hearing:${id}`);
        if (snap?.data) {
          dispatch(desk.actions.load(snap.data));
          return;
        }
      }
      throw err;
    }
  }

  async function loadQueue() {
    const all = await pending();
    setQueueRows(all.filter((x) => x.role === role && x.id === id));
  }

  async function sync() {
    const list = (await pending()).filter(
      (x) => x.role === role && x.id === id && x.status === "unsent",
    );
    for (const row of list) {
      try {
        await api(path + "/notes", row.payload);
        await markStatus(row.tag, "acknowledged");
      } catch (e) {
        await markStatus(row.tag, "rejected", e.message);
      }
    }
    await loadQueue();
    await refresh();
  }

  async function annotate(text, op) {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 90) return;
    const tag = crypto.randomUUID();
    const matching = (notes.visible || []).find(
      (n) => n.text === trimmed && n.version === s.version,
    );
    const seen = matching ? matching.tags || [matching.tag] : [];
    await enqueue({
      tag,
      id,
      role,
      status: "unsent",
      payload: { tag, version: s.version, text: trimmed, op, seen },
    });
    setNote("");
    await loadQueue();
    if (navigator.onLine) await sync();
  }

  useEffect(() => {
    const onOnline = () => {
      setOnline(true);
      if (token) task(sync);
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [token, id, role]);

  useEffect(() => {
    if (!token) return;
    task(async () => {
      await loadQueue();
      await refresh();
    });
    const controller = new AbortController();
    let lastApplied = s?.version ?? 0;

    async function subscribeSse() {
      try {
        const res = await fetch(`/${path}/feed?after=${lastApplied}`, {
          headers: { Authorization: "Bearer " + token },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            try {
              const ev = JSON.parse(line.slice(5).trim());
              if (typeof ev.version !== "number" || ev.version <= lastApplied) {
                continue; // ignore duplicates / out-of-order
              }
              lastApplied = ev.version;
              if (at === "") {
                refresh().catch(() => {});
              } else {
                const pinned = Number(at);
                if (ev.version > pinned) setNewerCount(ev.version - pinned);
              }
            } catch {
              // ignore heartbeat/parse glitches
            }
          }
        }
      } catch {
        // aborted or offline
      }
    }

    void subscribeSse();
    return () => controller.abort();
  }, [token, at, id]);

  useEffect(() => {
    if (!playing || !s?.trace?.length) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const delay = reduced ? 100 : 800;
    const t = setTimeout(() => {
      setAnimIdx((prev) => {
        if (prev + 1 >= s.trace.length) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, delay);
    return () => clearTimeout(t);
  }, [playing, animIdx, s]);

  function runWorkerPreview(doc) {
    if (!workerRef.current) {
      workerRef.current = new Worker("/worker.js");
      workerRef.current.onmessage = (ev) => {
        if (ev.data.requestId === workerReqId.current) {
          setWorkerPreview(ev.data);
        }
      };
    }
    workerReqId.current += 1;
    workerRef.current.postMessage({
      requestId: workerReqId.current,
      charter: doc,
    });
  }

  const command = (action, extra = {}) =>
    task(async () => {
      await api(path, {
        action,
        ...extra,
        key: crypto.randomUUID(),
        version: s.version,
      });
      await refresh();
    });

  const alertBox = error ? (
    <div role="alert" className="alert-box">
      {error}
    </div>
  ) : null;

  if (!token) {
    return (
      <main className="login">
        <b>OFFICE OF TOMORROW / 01</b>
        <h1>Postmark</h1>
        <p>Temporal correspondence tribunal</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            task(async () => {
              const res = await api("login", { name: role, password });
              setToken(res.token);
              setRefreshToken(res.refreshToken);
              setPassword("");
              updateShareParams({ hearing: id });
            });
          }}
        >
          <label>
            Desk
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              {["clerk", "inspector", "judge"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Passphrase
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          <label>
            Hearing
            <input
              value={id}
              onChange={(e) => setId(e.target.value)}
              pattern="[a-z0-9-]{1,40}"
              required
            />
          </label>
          <button type="submit">Enter office</button>
        </form>
        {alertBox}
      </main>
    );
  }

  if (!s || !charter) return <main>Loading record…{alertBox}</main>;

  const rulingText =
    `Hearing '${id}' (${charter.title}) is ${s.phase} at decision v${s.version} (delivery ${s.deliveryIndex}, register ${s.bits}). ${
      s.trace.length
        ? `Clerk path: ${s.trace.join(" -> ")}.`
        : "No deliveries recorded."
    } ${
      s.proof?.unexplained?.length
        ? `Authorship test: ${s.proof.unexplained.join(", ")} lack admissible origin; the city cannot claim independent authorship.`
        : "Authorship test: all present letters are grounded from empty mail."
    } ${s.alarm ? "ALARM state observed." : "No alarm breach."}`.slice(0, 800);

  return (
    <main>
      <header>
        <b>
          POSTMARK / {id} / {role} /{" "}
          {online ? "ONLINE" : "OFFLINE (STALE RISK)"}
        </b>
        <button
          onClick={async () => {
            await api("logout", {}).catch(() => {});
            setToken("");
            setRefreshToken("");
          }}
        >
          Sign out
        </button>
      </header>
      <h1>{charter.title}</h1>
      <div className="bar">
        <strong>
          {s.phase} · v{s.version} (d{s.deliveryIndex})
        </strong>
        <code>{s.bits}</code>
        <span>{s.alarm ? "[ALARM]" : "[CLEAR]"}</span>
        <select
          aria-label="Version"
          value={at}
          onChange={(e) => {
            setAt(e.target.value);
            updateShareParams({ at: e.target.value });
          }}
        >
          <option value="">Live register</option>
          {[0, ...events.map((e) => e.version)].map((x) => (
            <option key={x} value={x}>
              Version {x}
            </option>
          ))}
        </select>
        {newerCount > 0 && (
          <button
            onClick={() => {
              setAt("");
              updateShareParams({ at: "" });
            }}
          >
            {newerCount} newer decision(s) — Jump to live
          </button>
        )}
      </div>

      <nav aria-label="Sections">
        {[
          ["/register", "Register"],
          ["/editor", "Editor"],
          ["/laboratory", "Laboratory"],
          ["/margins", "Margins"],
          ["/journal", "Journal"],
          ["/appeal", "Appeal"],
        ].map(([to, label]) => (
          <NavLink
            key={to}
            to={`${to}?${searchParams.toString()}`}
            className={({ isActive }) => (isActive ? "nav-active" : "")}
          >
            {label}
          </NavLink>
        ))}
      </nav>
      {alertBox}

      <Routes>
        <Route path="/" element={<Navigate to="/register" replace />} />

        <Route
          path="/register"
          element={
            <>
              <div className="slots">
                {charter.letters.map((x) => {
                  const isPresent = s.letters.includes(x);
                  const isSel = selectedLetter === x;
                  return (
                    <article
                      key={x}
                      className={`${isPresent ? "on" : ""} ${isSel ? "selected" : ""}`}
                    >
                      <button
                        className="letter-select"
                        onClick={() => {
                          setSelectedLetter(x);
                          updateShareParams({ letter: x });
                        }}
                      >
                        <b>{x}</b> [{isPresent ? "ON" : "OFF"}]
                      </button>
                      {s.enabled.includes(x) && s.phase === "Active" && (
                        <button
                          disabled={role !== "clerk" || busy || at !== ""}
                          onClick={() => command("deliver", { letter: x })}
                        >
                          Flip {x}
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>

              <fieldset disabled={busy || at !== ""}>
                {role === "clerk" && s.phase === "Closed" && (
                  <>
                    <select
                      aria-label="Opening"
                      value={start}
                      onChange={(e) => setStart(+e.target.value)}
                    >
                      {charter.starts.map((a, i) => (
                        <option value={i} key={i}>
                          {i} / {a.join(", ") || "Empty"}
                        </option>
                      ))}
                    </select>
                    <button onClick={() => command("open", { start })}>
                      Open hearing
                    </button>
                  </>
                )}
                {role === "inspector" && s.phase === "Active" && (
                  <button onClick={() => command("seal")}>
                    Seal transcript
                  </button>
                )}
                {role === "judge" && s.phase === "Sealed" && (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={adverse}
                        onChange={(e) => setAdverse(e.target.checked)}
                      />{" "}
                      Adverse finding
                    </label>
                    <input
                      placeholder="Finding note"
                      value={findingNote}
                      onChange={(e) => setFindingNote(e.target.value)}
                    />
                    <button
                      onClick={() =>
                        command("publish", { adverse, findingNote })
                      }
                    >
                      Publish finding
                    </button>
                  </>
                )}
              </fieldset>

              <div className="columns">
                <section>
                  <h2>Standing orders</h2>
                  {charter.rules.map((r, idx) => (
                    <div key={r}>
                      <code>
                        {idx + 1}. {r}
                      </code>
                    </div>
                  ))}
                </section>
                <section>
                  <h2>Delivery trace & animation</h2>
                  <div className="anim-controls">
                    <button
                      onClick={() => setAnimIdx((i) => Math.max(0, i - 1))}
                    >
                      Step Back
                    </button>
                    <button onClick={() => setPlaying((p) => !p)}>
                      {playing ? "Pause" : "Play"}
                    </button>
                    <button
                      onClick={() =>
                        setAnimIdx((i) =>
                          Math.min((s.trace.length || 1) - 1, i + 1),
                        )
                      }
                    >
                      Step Forward
                    </button>
                  </div>
                  {s.trace.map((v, i) => (
                    <div
                      key={i}
                      className={i === animIdx ? "trace-active" : ""}
                    >
                      d{i} · <code>{v}</code> {i === animIdx ? "[STEP]" : ""}
                    </div>
                  ))}
                  <p>
                    Unexplained ·{" "}
                    {s.proof.unexplained.join(", ") || "None (Grounded)"}
                  </p>
                  {s.repeatInfo && (
                    <p>
                      Repeat detected at index {s.repeatInfo.earlierIndex} ·
                      Cycle: <code>{s.repeatInfo.cycle.join(" -> ")}</code>
                    </p>
                  )}
                </section>
              </div>
            </>
          }
        />

        <Route
          path="/editor"
          element={
            <section>
              <h2>Charter Editor</h2>
              <textarea
                rows={12}
                style={{ width: "100%", fontFamily: "monospace" }}
                value={editorText}
                onChange={(e) => setEditorText(e.target.value)}
              />
              <div className="bar">
                <button
                  onClick={() =>
                    task(async () => {
                      try {
                        const parsed = JSON.parse(editorText);
                        runWorkerPreview(parsed);
                        const res = await api("api/charter", parsed);
                        setLastValidCharter(res.charter);
                        setRejectedEdit(null);
                        await refresh();
                      } catch (e) {
                        setRejectedEdit({
                          source: editorText,
                          error: e.message,
                        });
                        throw e;
                      }
                    })
                  }
                >
                  Validate & Apply Charter
                </button>
                <button
                  onClick={() =>
                    task(async () => {
                      const parsed = JSON.parse(editorText);
                      const canon = await api("api/charter/canonical", parsed);
                      setEditorText(JSON.stringify(canon, null, 2));
                    })
                  }
                >
                  Export Canonical
                </button>
              </div>
              {workerPreview && (
                <p>
                  Web Worker preview:{" "}
                  {workerPreview.ok
                    ? `${workerPreview.fixed.length} fixed registers`
                    : workerPreview.error}
                </p>
              )}
              {rejectedEdit && (
                <details open>
                  <summary>
                    Rejected edit preserved (previous charter unchanged)
                  </summary>
                  <p>Diagnostic: {rejectedEdit.error}</p>
                  <pre>{rejectedEdit.source}</pre>
                </details>
              )}
              {lastValidCharter && (
                <details>
                  <summary>Last accepted charter</summary>
                  <pre>{JSON.stringify(lastValidCharter, null, 2)}</pre>
                </details>
              )}
            </section>
          }
        />

        <Route
          path="/laboratory"
          element={
            <>
              <section>
                <h2>Permit selection & Analysis</h2>
                {charter.permits.map((p) => (
                  <button
                    key={p.id}
                    aria-current={ids.includes(p.id)}
                    onClick={() =>
                      setIds(
                        ids.includes(p.id)
                          ? ids.filter((i) => i !== p.id)
                          : [...ids, p.id],
                      )
                    }
                  >
                    {p.id} / {p.add ? "add " + p.add : "cut " + p.cut} / cost{" "}
                    {p.cost}
                  </button>
                ))}
                <p>Selected · {ids.join(", ") || "none"}</p>
                <button
                  onClick={() =>
                    task(async () =>
                      setResult(
                        await api(path + "/analysis?permits=" + ids.join(",")),
                      ),
                    )
                  }
                >
                  Explore
                </button>
                <button
                  onClick={() =>
                    task(async () =>
                      setPlanFull(await api(path + "/plan/full")),
                    )
                  }
                >
                  Compare plans (under loss)
                </button>

                {planFull && (
                  <div className="panel">
                    <h3>Mayor's Sealed Pouch ({planFull.status})</h3>
                    {planFull.winner && (
                      <p>
                        Winner: {planFull.winner.ids.join(" + ") || "Empty"} ·
                        cost {planFull.winner.cost} · maxRun{" "}
                        {planFull.winner.maxRunLength}
                      </p>
                    )}
                    {planFull.noLossWinner && (
                      <p>
                        No-loss winner:{" "}
                        {planFull.noLossWinner.ids.join(" + ") || "Empty"} ·
                        cost {planFull.noLossWinner.cost}
                      </p>
                    )}
                    <p>
                      Evaluated {planFull.metrics.distinctRuleSetsEvaluated}{" "}
                      distinct rule sets in {planFull.metrics.runtimeMs}ms
                    </p>
                  </div>
                )}

                <div className="bar">
                  <input
                    value={word}
                    onChange={(e) => setWord(e.target.value)}
                    placeholder={s.bits}
                    aria-label="Register word"
                  />
                  <button
                    onClick={() =>
                      task(async () =>
                        setProof(
                          await api(path + "/check", {
                            bits: word || s.bits,
                            permits: ids,
                          }),
                        ),
                      )
                    }
                  >
                    Inspect
                  </button>
                  <button
                    onClick={() =>
                      task(async () =>
                        setSupportRes(
                          await api(path + "/support", {
                            bits: word || s.bits,
                            target: selectedLetter || charter.letters[0],
                            permits: ids,
                          }),
                        ),
                      )
                    }
                  >
                    Min Support ({selectedLetter || charter.letters[0]})
                  </button>
                </div>
                {proof && <pre>{JSON.stringify(proof, null, 2)}</pre>}
                {supportRes && <pre>{JSON.stringify(supportRes, null, 2)}</pre>}
              </section>

              {result && (
                <section>
                  <h2>
                    Truth: {result.truth.category} (Fixed:{" "}
                    {result.truth.fixedCount}, Grounded:{" "}
                    {result.truth.groundedCount})
                  </h2>
                  <h3>State Graph (Keyboard-Operable SVG)</h3>
                  {(() => {
                    const states = result.runs[0]?.states || [];
                    const edges = result.runs[0]?.edges || [];
                    const cols = Math.max(1, Math.min(4, states.length));
                    const pos = new Map(
                      states.map((st, idx) => [
                        st,
                        {
                          x: 90 + (idx % cols) * 190,
                          y: 55 + Math.floor(idx / cols) * 110,
                        },
                      ]),
                    );
                    const h = Math.max(
                      140,
                      Math.ceil(states.length / cols) * 110 + 30,
                    );
                    return (
                      <svg
                        viewBox={`0 0 820 ${h}`}
                        style={{
                          width: "100%",
                          maxWidth: "820px",
                          background: "#f8fafc",
                          border: "1px solid #cbd5e1",
                          borderRadius: "8px",
                          marginBottom: "1rem",
                        }}
                        role="img"
                        aria-label="Reachable state graph"
                      >
                        <defs>
                          <marker
                            id="arrow"
                            viewBox="0 0 10 10"
                            refX="9"
                            refY="5"
                            markerWidth="6"
                            markerHeight="6"
                            orient="auto-start-reverse"
                          >
                            <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569" />
                          </marker>
                        </defs>
                        {edges.map((e, i) => {
                          const p1 = pos.get(e.from);
                          const p2 = pos.get(e.to);
                          if (!p1 || !p2) return null;
                          const mx = (p1.x + p2.x) / 2;
                          const my = (p1.y + p2.y) / 2 - 8;
                          return (
                            <g key={i}>
                              <line
                                x1={p1.x}
                                y1={p1.y}
                                x2={p2.x}
                                y2={p2.y}
                                stroke="#64748b"
                                strokeWidth="1.5"
                                markerEnd="url(#arrow)"
                              />
                              <text
                                x={mx}
                                y={my}
                                fontSize="11"
                                fill="#1e293b"
                                fontWeight="600"
                              >
                                {e.letter}
                              </text>
                            </g>
                          );
                        })}
                        {states.map((st) => {
                          const p = pos.get(st);
                          const isSel = selectedState === st;
                          const isAlarm = result.runs[0]?.alarms.includes(st);
                          const isTerm = result.runs[0]?.terminal.includes(st);
                          return (
                            <g
                              key={st}
                              role="button"
                              tabIndex={0}
                              aria-label={`State ${st}`}
                              onClick={() => setSelectedState(st)}
                              onKeyDown={(ev) => {
                                if (ev.key === "Enter" || ev.key === " ") {
                                  ev.preventDefault();
                                  setSelectedState(st);
                                }
                              }}
                              style={{ cursor: "pointer" }}
                            >
                              <rect
                                x={p.x - 58}
                                y={p.y - 22}
                                width="116"
                                height="44"
                                rx="8"
                                fill={
                                  isAlarm
                                    ? "#fee2e2"
                                    : isTerm
                                      ? "#dcfce7"
                                      : "#ffffff"
                                }
                                stroke={isSel ? "#b91c1c" : "#1e293b"}
                                strokeWidth={isSel ? "3" : "1.5"}
                              />
                              <text
                                x={p.x}
                                y={p.y + 4}
                                textAnchor="middle"
                                fontSize="12"
                                fontFamily="monospace"
                                fontWeight="700"
                                fill="#0f172a"
                              >
                                {st}
                              </text>
                            </g>
                          );
                        })}
                      </svg>
                    );
                  })()}
                  <h3>Equivalent State Table (Keyboard Operable)</h3>
                  <table>
                    <thead>
                      <tr>
                        <th>State</th>
                        <th>Outgoing</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(result.runs[0]?.states || []).map((st) => {
                        const out = (result.runs[0]?.edges || []).filter(
                          (e) => e.from === st,
                        );
                        return (
                          <tr key={st}>
                            <td>
                              <button onClick={() => setSelectedState(st)}>
                                <code>{st}</code>
                              </button>
                            </td>
                            <td>
                              {out
                                .map((e) => `${e.letter}->${e.to}`)
                                .join(", ") || "Terminal"}
                            </td>
                            <td>
                              {result.runs[0]?.alarms.includes(st)
                                ? "[ALARM]"
                                : "[OK]"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {selectedState && (
                    <p>
                      Selected state <code>{selectedState}</code> — Incoming:{" "}
                      {(result.runs[0]?.edges || [])
                        .filter((e) => e.to === selectedState)
                        .map((e) => `${e.from} (${e.letter})`)
                        .join(", ") || "Start"}
                    </p>
                  )}
                </section>
              )}

              <section>
                <h2>Split Docket & Forked Rehearsal</h2>
                <div className="bar">
                  <input
                    value={forkAt}
                    onChange={(e) => setForkAt(e.target.value)}
                    placeholder="Version"
                    aria-label="Fork version"
                  />
                  <input
                    value={forkLetter}
                    onChange={(e) => setForkLetter(e.target.value)}
                    placeholder="Alt letter"
                    aria-label="Alternative letter"
                  />
                  <button
                    onClick={() =>
                      task(async () =>
                        setForkResult(
                          await api(
                            `${path}/fork?at=${forkAt}&letter=${forkLetter}`,
                          ),
                        ),
                      )
                    }
                  >
                    Fork Rehearsal
                  </button>
                </div>
                <div className="split-toggle">
                  <button onClick={() => setSplitTab("official")}>
                    Official Trace
                  </button>
                  <button onClick={() => setSplitTab("fork")}>
                    Private Fork
                  </button>
                </div>
                <div className="columns split-docket">
                  <div className={splitTab === "official" ? "" : "hide-narrow"}>
                    <h3>Official Trace</h3>
                    {events.map((e) => (
                      <div key={e.version}>
                        v{e.version}: {e.command.action}{" "}
                        {e.command.letter || ""} →{" "}
                        <code>{e.snapshot.trace.at(-1)}</code>
                      </div>
                    ))}
                  </div>
                  <div className={splitTab === "fork" ? "" : "hide-narrow"}>
                    <h3>Private Fork Comparison</h3>
                    {forkResult ? (
                      <pre>{JSON.stringify(forkResult, null, 2)}</pre>
                    ) : (
                      <p>Run a fork rehearsal above to compare.</p>
                    )}
                  </div>
                </div>
              </section>
            </>
          }
        />

        <Route
          path="/margins"
          element={
            <section>
              <h2>Margin notes (OR-Set)</h2>
              <label>
                Annotation (1–90 chars)
                <input
                  value={note}
                  maxLength={90}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <button
                disabled={!note.trim()}
                onClick={() => task(() => annotate(note, "add"))}
              >
                Add note
              </button>
              <button onClick={() => task(sync)}>Sync drafts</button>

              <h3>Pending Queue (Actor: {role})</h3>
              {["unsent", "acknowledged", "rejected"].map((st) => {
                const items = queueRows.filter((q) => q.status === st);
                return (
                  <div key={st}>
                    <strong>
                      {st.toUpperCase()} ({items.length})
                    </strong>
                    {items.map((r) => (
                      <div key={r.tag}>
                        <code>{r.payload.op}</code> "{r.payload.text}"{" "}
                        {r.error ? `(${r.error})` : ""}
                      </div>
                    ))}
                  </div>
                );
              })}

              <h3>Visible Merged Annotations</h3>
              {(notes.visible || []).map((n) => (
                <p key={`${n.version}-${n.text}`}>
                  v{n.version} · {n.text} ·{" "}
                  <small>
                    Contributors: {(n.contributors || []).join(", ")}
                  </small>{" "}
                  <button
                    onClick={() => task(() => annotate(n.text, "remove"))}
                  >
                    Remove
                  </button>
                </p>
              ))}
            </section>
          }
        />

        <Route
          path="/journal"
          element={
            <section>
              <h2>Hearing journal & Bulletins</h2>
              <Download title={id} data={events} />
              {events.map((e) => (
                <div key={e.version}>
                  <button
                    onClick={() => {
                      setAt(String(e.version));
                      updateShareParams({ at: String(e.version) });
                    }}
                  >
                    v{e.version}
                  </button>{" "}
                  {e.actor} / {e.command.action} {e.command.letter} /{" "}
                  <code>{e.snapshot.letters.join(" ") || "EMPTY"}</code>
                </div>
              ))}
              <h3>Printing Press Status</h3>
              <p>
                Stored: {bulletins.rows?.length ?? 0} · Highest Stored: v
                {bulletins.highestStored ?? 0} · Highest Contiguous: v
                {bulletins.highestContiguous ?? 0} · Oldest Gap:{" "}
                {bulletins.oldestGap ?? "None"}
              </p>
              <h3>Printable Ruling ({rulingText.split(/\s+/).length} words)</h3>
              <blockquote className="ruling-box">{rulingText}</blockquote>
              <button onClick={() => window.print()}>Print Ruling</button>
            </section>
          }
        />

        <Route
          path="/appeal"
          element={
            <section>
              <h2>Part D: Appeal & Prediction</h2>
              <div className="panel">
                <label>
                  Old Input Summary
                  <input
                    value={predOld}
                    onChange={(e) => setPredOld(e.target.value)}
                  />
                </label>
                <label>
                  New Input Summary
                  <input
                    value={predNew}
                    onChange={(e) => setPredNew(e.target.value)}
                  />
                </label>
                <label>
                  Predicted Conclusion
                  <input
                    value={predConclusion}
                    onChange={(e) => setPredConclusion(e.target.value)}
                  />
                </label>
                <label>
                  Reason
                  <textarea
                    value={predReason}
                    onChange={(e) => setPredReason(e.target.value)}
                  />
                </label>
                <button
                  disabled={!!prediction}
                  onClick={() =>
                    setPrediction({
                      lockedAt: new Date().toISOString(),
                      oldInput: predOld,
                      newInput: predNew,
                      predictedConclusion: predConclusion,
                      reason: predReason,
                      immutable: true,
                    })
                  }
                >
                  Lock Immutable Prediction
                </button>
              </div>
              {prediction && (
                <>
                  <pre>{JSON.stringify(prediction, null, 2)}</pre>
                  <Download
                    title={`appeal-${id}`}
                    data={{
                      hearing: id,
                      prediction,
                      currentState: s,
                      events,
                      bulletins,
                    }}
                  />
                </>
              )}
            </section>
          }
        />
      </Routes>
    </main>
  );
}

function Download({ title, data }) {
  return (
    <a
      download={title + ".json"}
      href={
        "data:application/json;charset=utf-8," +
        encodeURIComponent(JSON.stringify(data, null, 2))
      }
    >
      Export JSON
    </a>
  );
}

createRoot(document.getElementById("root")).render(
  <Provider store={store}>
    <HashRouter>
      <Office />
    </HashRouter>
  </Provider>,
);
