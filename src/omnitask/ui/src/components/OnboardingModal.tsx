import { useState } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import type { ProtocolDescriptor } from "../types";

interface OnboardingModalProps {
  protocols: ProtocolDescriptor[];
  onFinish: (options?: { openSettings?: boolean; createJob?: boolean }) => void;
}

export function OnboardingModal({ protocols, onFinish }: OnboardingModalProps) {
  const [step, setStep] = useState(0);
  const localCount = protocols.filter((p) => p.category === "local").length;

  return (
    <div className="modal-scrim" role="dialog" aria-modal="true" aria-label="OmniTask Setup Guide">
      <div className="modal-card">
        {step === 0 && (
          <div>
            <h2 className="modal-title">Welcome to OmniTask</h2>
            <p className="modal-sub">
              Your autonomous desktop worker. Teach any computer task once in plain language or by demonstrating it on screen, and OmniTask learns a reusable playbook, verifies each action, and runs it on your schedule.
            </p>
          </div>
        )}

        {step === 1 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <h2 className="modal-title">How to use OmniTask</h2>
              <p className="modal-sub">Three simple actions cover every workflow.</p>
            </div>

            <div className="guide-step-row">
              <div className="guide-num">1</div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Teach or dictate a job</div>
                <div className="small dim">
                  Describe what you want done in the bottom composer using text or voice. OmniTask builds a reusable playbook automatically.
                </div>
              </div>
            </div>

            <div className="guide-step-row">
              <div className="guide-num">2</div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Demonstrate with Watch & Learn</div>
                <div className="small dim">
                  Click the eye icon in the composer to perform the task once on screen. OmniTask learns the intent behind each step, not fragile coordinates.
                </div>
              </div>
            </div>

            <div className="guide-step-row">
              <div className="guide-num">3</div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Pick a mode and press Run</div>
                <div className="small dim">
                  Choose Guide, Dry-Run, Supervised, or Full Autonomous in the header. Use the single Run / Stop button — or press Esc anytime to stop immediately.
                </div>
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <h2 className="modal-title">Choose your model</h2>
              <p className="modal-sub">
                OmniTask works fully offline with {localCount} local loopback options or any compatible HTTPS endpoint. You can also skip this for now and explore Dry-Run and playbook teaching right away.
              </p>
            </div>
            <div className="guide-step-row">
              <div className="guide-num"><Check size={14} /></div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Private & local by default</div>
                <div className="small dim">
                  API keys stay encrypted in your OS keychain. You can configure endpoints, themes, and login launch anytime in Settings.
                </div>
              </div>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button
                className="btn"
                onClick={() => onFinish({ openSettings: true })}
              >
                Open model settings
              </button>
            </div>
          </div>
        )}

        <div className="row-between" style={{ paddingTop: 4 }}>
          <div className="progress-dots">
            {[0, 1, 2].map((i) => (
              <span key={i} className={`progress-dot ${step === i ? "active" : ""}`} />
            ))}
          </div>

          <div className="row" style={{ gap: 8 }}>
            {step === 0 ? (
              <button className="btn btn-ghost btn-sm" onClick={() => onFinish()}>
                Skip
              </button>
            ) : (
              <button className="btn btn-ghost btn-sm" onClick={() => setStep((s) => s - 1)}>
                <ArrowLeft size={14} /> Back
              </button>
            )}

            {step < 2 ? (
              <button className="btn btn-primary btn-sm" onClick={() => setStep((s) => s + 1)}>
                Next <ArrowRight size={14} />
              </button>
            ) : (
              <button
                className="btn btn-primary btn-sm"
                onClick={() => onFinish({ createJob: true })}
              >
                Start using OmniTask
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
