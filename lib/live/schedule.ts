/** När NBA-bevakningen ska gå. Timmar är svensk tid, 0–23. */
export type WatchPlan = {
  /** Första timmen i fönstret. null = ingen undre gräns: bevaka från start till untilHour. */
  fromHour: number | null;
  untilHour: number;
  /** Passet slutar självt efter så här många minuter. null = ingen egen gräns. */
  stopAfterMin: number | null;
};

/** Ligger timmen i [from, until)? Fönstret får gå över midnatt (12–06). */
export function inWindow(hour: number, from: number, until: number): boolean {
  return from < until ? hour >= from && hour < until : hour >= from || hour < until;
}

/** Varför bevakningen ska sluta nu, eller null om den ska fortsätta. */
export function stopReason(plan: WatchPlan, startedHour: number, hour: number, elapsedMin: number): "tid" | "pass" | null {
  const { fromHour, untilHour, stopAfterMin } = plan;
  // Utan undre gräns räknas sluttiden från starttimmen: start 23, slut 06 går över natten.
  const over =
    fromHour != null
      ? !inWindow(hour, fromHour, untilHour)
      : startedHour >= untilHour
        ? hour >= untilHour && hour < startedHour
        : hour >= untilHour;
  if (over) return "tid";
  return stopAfterMin != null && elapsedMin >= stopAfterMin ? "pass" : null;
}
