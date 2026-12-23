"use client";

import { useEffect, useState } from "react";
import { Video } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { ZOOM_LINK_LEAD_MINUTES, isZoomLinkActive } from "@/lib/utils";

// How often a waiting button re-checks the clock.
const RECHECK_MS = 15_000;

// Renders the Zoom join/start link as a real link once active, or a
// disabled placeholder before that — starting from what the server decided
// at render time (`initialActive`), then turning on in the browser once the
// activation time comes, with no page refresh needed.
//
// It re-checks the clock every few seconds and the moment the page is shown
// again (switching back to the tab or app, unlocking the phone), instead of
// one long timer: a parent who confirmed the night before and came back to
// the same open page at slot time used to find the button still greyed out,
// because a timer was only set when activation was under 12 hours away, and
// phones pause timers on pages in the background anyway. Once on, it stays
// on until the page is reloaded.
export function ZoomLinkGate({
  startsAt,
  endsAt,
  href,
  label,
  initialActive,
  inactiveHint,
  children,
}: {
  startsAt: string;
  endsAt?: string | null;
  href: string;
  label: string;
  initialActive: boolean;
  inactiveHint?: string;
  children?: React.ReactNode; // extra content shown only once active (e.g. passcode)
}) {
  const [active, setActive] = useState(initialActive);

  useEffect(() => {
    if (active) return;
    // Already past the slot's end — this one just stays inactive.
    if (endsAt && Date.now() > new Date(endsAt).getTime()) return;
    const check = () => {
      if (isZoomLinkActive(startsAt, endsAt)) setActive(true);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    check();
    const timer = setInterval(check, RECHECK_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check); // restored from the back/forward cache
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
    };
  }, [active, startsAt, endsAt]);

  if (active) {
    return (
      <div className="space-y-1.5">
        <a href={href} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "sm" })}>
          <Video className="size-4" />
          {label}
        </a>
        {children}
      </div>
    );
  }

  const isOver = endsAt ? Date.now() > new Date(endsAt).getTime() : false;

  return (
    <div className="space-y-1.5">
      <span
        aria-disabled="true"
        title={isOver ? "This slot has ended" : `Available ${ZOOM_LINK_LEAD_MINUTES} minutes before the slot`}
        className={buttonVariants({ size: "sm", variant: "outline" }) + " pointer-events-none opacity-50"}
      >
        <Video className="size-4" />
        {label}
      </span>
      {!isOver && inactiveHint && <p className="text-xs text-muted-foreground">{inactiveHint}</p>}
    </div>
  );
}
