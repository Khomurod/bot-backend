import React, { useState } from "react";
import CelebrationVideoCard from "./grossRace/CelebrationVideoCard";
import SafetyScreensCard from "./grossRace/SafetyScreensCard";
import WindowsSoundCard from "./grossRace/WindowsSoundCard";

/**
 * Settings → Gross Grand Prix: the office race screens at /dispatch and
 * /dispatchteam. The video after the 4 PM celebration (see, pause, replace,
 * delete), Samsara safety events on the screens and their secret link, and how
 * to set up a Windows computer so it always plays with sound — its shortcuts
 * carry the screen link once there is one.
 * docs/architecture/gross-race.md, docs/architecture/gross-race-safety-events.md.
 */
export default function GrossRaceTab() {
  const [screenKey, setScreenKey] = useState(null);
  return (
    <div>
      <CelebrationVideoCard />
      <SafetyScreensCard onKey={setScreenKey} />
      <WindowsSoundCard screenKey={screenKey} />
    </div>
  );
}
