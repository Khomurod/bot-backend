import React from "react";
import "./safety.css";

const TEXT = {
  loading: "Example page: looking for the latest Samsara event and its video…",
  signin: "Example page: sign in to the admin panel in this browser (full access), then open this page again.",
  none: "Example page: no Samsara event has been recorded yet.",
  error: "Example page: the latest Samsara event could not be loaded. Trying again every 30 seconds.",
};

/** What /dispatch/examplesam is waiting for, in a corner of the board (useSafetyEvents `example`). */
export default function SafetyExampleNote({ state }) {
  const text = TEXT[state && state.status] || TEXT.loading;
  return (
    <div className="gr-safety-note" role="status">
      {text}
      {state && state.status === "signin" && <> <a href="/admin">Open the admin panel</a></>}
    </div>
  );
}
