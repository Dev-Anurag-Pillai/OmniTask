import { useEffect, useState } from "react";
import { Maximize2, Play, Square } from "lucide-react";
import { call } from "../api";
import type { BootstrapPayload, JobRecord } from "../types";

export function OmniBar() {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    call<BootstrapPayload>("omnitask:bootstrap")
      .then((data) => {
        setJobs(data.jobs);
        setRecording(data.recording);
        if (data.jobs[0]) setSelectedId(data.jobs[0].id);
      })
      .catch(() => {});
  }, []);

  return (
    <div className="omnibar-wrap">
      <div className="omnibar-pill">
        <div className="brand-mark" style={{ width: 26, height: 26, fontSize: 12 }}>
          OT
        </div>
        <select
          style={{ flex: 1 }}
          value={selectedId}
          onChange={(e) => setSelectedId(e.target.value)}
        >
          {jobs.length === 0 ? (
            <option value="">No trained jobs</option>
          ) : (
            jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))
          )}
        </select>
        {recording && <span className="badge danger">Recording</span>}
        <button
          className="btn btn-primary btn-sm"
          disabled={!selectedId}
          onClick={() => call("omnitask:runtime:run", { jobId: selectedId })}
        >
          <Play size={12} /> Run
        </button>
        <button
          className="btn btn-danger btn-sm"
          title="Emergency Stop (Esc)"
          onClick={() => call("omnitask:runtime:stop")}
        >
          <Square size={12} />
        </button>
        <button
          className="btn btn-ghost btn-sm"
          title="Open OmniTask Studio"
          onClick={() => call("omnitask:window:focus-studio")}
        >
          <Maximize2 size={14} />
        </button>
      </div>
    </div>
  );
}
