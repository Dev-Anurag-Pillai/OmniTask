import { useEffect, useState } from "react";
import { Maximize2, Play, Square } from "lucide-react";
import { call, subscribe } from "../api";
import type { BootstrapPayload, JobRecord } from "../types";

export function OmniBar() {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [statusText, setStatusText] = useState("");

  useEffect(() => {
    call<BootstrapPayload>("omnitask:bootstrap")
      .then((data) => {
        setJobs(data.jobs);
        setIsRunning(!!data.schedulerStatus.queue.active);
        if (data.jobs[0]) setSelectedId(data.jobs[0].id);
      })
      .catch(() => {});

    const unsub = subscribe("omnitask:event", (evt) => {
      const ev = evt as { type?: string; message?: string };
      if (ev.type === "run_started") {
        setIsRunning(true);
        setStatusText("Starting…");
      }
      if (ev.type === "status" && ev.message) setStatusText(ev.message);
      if (ev.type === "run_finished" || ev.type === "interrupt") {
        setIsRunning(false);
        setStatusText("");
      }
    });
    return unsub;
  }, []);

  async function toggleRunStop() {
    if (isRunning) {
      await call("omnitask:runtime:stop");
      setIsRunning(false);
    } else if (selectedId) {
      setIsRunning(true);
      try {
        await call("omnitask:runtime:run", { jobId: selectedId });
      } finally {
        setIsRunning(false);
      }
    }
  }

  return (
    <div className="omnibar-wrap">
      <div className="omnibar-pill">
        {isRunning && statusText ? (
          <span
            style={{
              flex: 1,
              fontSize: 12.5,
              color: "#ececec",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
            title={statusText}
          >
            {statusText}
          </span>
        ) : (
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
          >
            {jobs.length === 0 ? (
              <option value="">No saved jobs</option>
            ) : (
              jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name}
                </option>
              ))
            )}
          </select>
        )}

        <button
          className={`btn btn-sm ${isRunning ? "btn-stop" : "btn-primary"}`}
          disabled={!isRunning && !selectedId}
          onClick={toggleRunStop}
        >
          {isRunning ? (
            <>
              <Square size={11} fill="currentColor" /> Stop
            </>
          ) : (
            <>
              <Play size={11} fill="currentColor" /> Run
            </>
          )}
        </button>

        <button
          className="icon-btn icon-btn-sm"
          title="Open OmniTask"
          onClick={() => call("omnitask:window:focus-studio")}
        >
          <Maximize2 size={14} />
        </button>
      </div>
    </div>
  );
}
