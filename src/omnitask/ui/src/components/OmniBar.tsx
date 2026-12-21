import { useEffect, useState } from "react";
import { Maximize2, Play, Square } from "lucide-react";
import { call, subscribe } from "../api";
import type { BootstrapPayload, JobRecord } from "../types";

export function OmniBar() {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [isRunning, setIsRunning] = useState(false);

  useEffect(() => {
    call<BootstrapPayload>("omnitask:bootstrap")
      .then((data) => {
        setJobs(data.jobs);
        setIsRunning(!!data.schedulerStatus.queue.active);
        if (data.jobs[0]) setSelectedId(data.jobs[0].id);
      })
      .catch(() => {});

    const unsub = subscribe("omnitask:event", (evt) => {
      const type = (evt as { type?: string }).type;
      if (type === "run_started") setIsRunning(true);
      if (type === "run_finished" || type === "interrupt") setIsRunning(false);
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
