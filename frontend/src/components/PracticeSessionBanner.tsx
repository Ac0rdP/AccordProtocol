import React from "react";

export interface PracticeSessionBannerProps {
  visible: boolean;
  title?: string;
  message?: string;
  onReset?: () => void;
}

export function PracticeSessionBanner({
  visible,
  title = "Practice Session Active",
  message = "Simulated treasury with fictional owners and isolated storage. No live RPC calls, wallet signing, or on-chain submissions can occur.",
  onReset,
}: PracticeSessionBannerProps) {
  if (!visible) return null;

  return (
    <div
      role="status"
      data-testid="practice-session-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
    >
      <div>
        <strong className="font-semibold text-amber-100">{title}: </strong>
        <span>{message}</span>
      </div>
      {onReset && (
        <button
          type="button"
          onClick={onReset}
          className="rounded border border-amber-400/50 px-2.5 py-1 text-xs font-medium text-amber-100 hover:bg-amber-500/20"
        >
          Reset practice session
        </button>
      )}
    </div>
  );
}

export default PracticeSessionBanner;
