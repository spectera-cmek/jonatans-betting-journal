"use client";

import { useState } from "react";
import { Topbar } from "@/components/Shell";
import { Card, Empty, Kpi, Skeleton } from "@/components/ui";
import { CASH_LABEL, CashDialog, type CashDraft } from "@/components/CashDialog";
import { I, IC } from "@/components/icons";
import { api } from "@/lib/fetcher";
import { dateShort, fmtDateTime, krFmt } from "@/lib/format";
import { toast } from "@/lib/toast";
import { useCash } from "@/lib/useData";
import type { CashBook, CashEntryView } from "@/lib/cash";

const LOG_ROWS = 20;
const tone = (n: number) => (Math.round(n) > 0 ? "pos" : Math.round(n) < 0 ? "neg" : "");
const signed = (n: number) => krFmt(n, Math.round(n) > 0);

/** The latest check: a tick when it matched to the krona, else the difference. */
function Check({ last }: { last: CashBook["lastBalance"] }) {
  if (!last) return <span style={{ color: "var(--dim2)" }}>—</span>;
  return (
    <>
      <span style={{ color: "var(--dim2)" }}>{dateShort(last.at)}</span>{" "}
      {last.diffKr === null ? "start" : Math.abs(last.diffKr) < 1 ? <span className="pos">✓</span> : signed(last.diffKr)}
    </>
  );
}

export default function CashPage() {
  const { data, error, reload } = useCash();
  const [draft, setDraft] = useState<CashDraft | null>(null);
  const [showAll, setShowAll] = useState(false);

  const remove = async (e: CashEntryView) => {
    if (!confirm(`Ta bort ${CASH_LABEL[e.kind].toLowerCase()} ${krFmt(e.amountKr)} hos ${e.bookmaker}?`)) return;
    try {
      await api.del(`/api/cash/${e.id}`);
      toast({ title: "Raden är borttagen", detail: `${e.bookmaker} · ${krFmt(e.amountKr)}` });
    } catch (err) {
      toast({ title: "Kunde inte ta bort", detail: (err as Error).message, tone: "neg" });
    }
    reload();
  };

  if (!data) {
    return (
      <>
        <Topbar title="Kassa" />
        {error ? <Card><Empty title="Kassaboken kunde inte läsas" hint={error} /></Card> : <Card><Skeleton h={180} /></Card>}
      </>
    );
  }
  if (!data.ready) {
    return (
      <>
        <Topbar title="Kassa" />
        <Card><Empty icon={IC.wallet} title="Kassaboken är inte påslagen än" hint="Tabellen saknas i databasen." /></Card>
      </>
    );
  }

  const { books, totals, withoutStart } = data;
  const log = showAll ? data.entries : data.entries.slice(0, LOG_ROWS);

  return (
    <>
      <Topbar
        title="Kassa"
        actions={
          <button className="ap-btn" onClick={() => setDraft({ bookmaker: "", kind: "deposit" })}>
            <I p={IC.plus} size={14} /> Ny rad
          </button>
        }
      />

      {books.length > 0 && (
        <div className="ap-kpi-row">
          <Kpi label="Kvar hos bolagen" value={krFmt(totals.expectedKr)} meta={`${books.length} bolag`} />
          <Kpi label="Insatt" value={krFmt(totals.depositedKr)} />
          <Kpi label="Uttaget" value={krFmt(totals.withdrawnKr)} />
          <Kpi label="I öppna spel" value={krFmt(totals.openKr)} />
        </div>
      )}

      {books.length > 0 && (
        <Card className="ap-cash-books" style={{ padding: 0, marginBottom: 12 }}>
          <div className="ap-card-head">
            <span role="heading" aria-level={2} className="ap-card-title">Per bolag</span>
          </div>
          <div className="ap-table-wrap">
            <div className="ap-table">
              <div className="ap-thead ap-cash-cols">
                <span>Bolag</span>
                <span className="ap-r">Insatt</span>
                <span className="ap-r">Uttaget</span>
                <span className="ap-r">Resultat</span>
                <span className="ap-r">Öppet</span>
                <span className="ap-r">Borde finnas</span>
                <span className="ap-r">Avstämt</span>
                <span />
              </div>
              {books.map((b) => (
                <div key={b.bookmaker} className="ap-trow ap-cash-cols">
                  <span className="ap-ell" style={{ fontWeight: 500 }}>{b.bookmaker}</span>
                  <span className="ap-r ap-num">{krFmt(b.depositedKr)}</span>
                  <span className="ap-r ap-num">{krFmt(b.withdrawnKr)}</span>
                  <span className={"ap-r ap-num " + tone(b.resultKr)}>{signed(b.resultKr)}</span>
                  <span className="ap-r ap-num" style={{ color: "var(--dim)" }}>{krFmt(b.openKr)}</span>
                  <span className="ap-r ap-num ap-cash-expected">{krFmt(b.expectedKr)}</span>
                  <span className="ap-r ap-num"><Check last={b.lastBalance} /></span>
                  <span className="ap-r">
                    <button className="ap-chip" aria-label={`Stäm av ${b.bookmaker}`} onClick={() => setDraft({ bookmaker: b.bookmaker, kind: "balance" })}>
                      Stäm av
                    </button>
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div className="ap-betcards is-flush">
            {books.map((b) => (
              <div key={b.bookmaker} className="ap-betcard">
                <div className="ap-betcard-top">
                  <span className="ap-betcard-event">{b.bookmaker}</span>
                  <b className="ap-num" style={{ fontSize: "var(--fs-lg)" }}>{krFmt(b.expectedKr)}</b>
                </div>
                <div className="ap-betcard-stats">
                  <div><span>Insatt</span><b>{krFmt(b.depositedKr)}</b></div>
                  <div><span>Uttaget</span><b>{krFmt(b.withdrawnKr)}</b></div>
                  <div><span>Resultat</span><b className={tone(b.resultKr)}>{signed(b.resultKr)}</b></div>
                  <div><span>Öppet</span><b>{krFmt(b.openKr)}</b></div>
                  <div><span>Avstämt</span><b><Check last={b.lastBalance} /></b></div>
                  <button className="ap-btn ghost" style={{ marginLeft: "auto" }} aria-label={`Stäm av ${b.bookmaker}`} onClick={() => setDraft({ bookmaker: b.bookmaker, kind: "balance" })}>
                    Stäm av
                  </button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {withoutStart.length > 0 && (
        <Card style={{ padding: 0, marginBottom: 12 }}>
          <div className="ap-card-head">
            <span role="heading" aria-level={2} className="ap-card-title">Ange dagens saldo</span>
            <span className="ap-t-sm ap-t-dim2">{withoutStart.length} bolag</span>
          </div>
          <div className="ap-cash-start">
            {withoutStart.map((b) => (
              <button key={b.bookmaker} className="ap-chip" onClick={() => setDraft({ bookmaker: b.bookmaker, kind: "balance" })}>
                {b.bookmaker}<span className="ap-num">{b.bets} spel</span>
              </button>
            ))}
          </div>
        </Card>
      )}

      {books.length === 0 && withoutStart.length === 0 && (
        <Card><Empty icon={IC.wallet} title="Inga bolag än" hint="Lägg till ett saldo eller en insättning." /></Card>
      )}

      {log.length > 0 && (
        <Card style={{ padding: 0 }}>
          <div className="ap-card-head">
            <span role="heading" aria-level={2} className="ap-card-title">Rader</span>
            {data.entries.length > LOG_ROWS && (
              <button className="ap-link" onClick={() => setShowAll((v) => !v)}>
                {showAll ? "Visa färre" : `Visa alla ${data.entries.length}`}
              </button>
            )}
          </div>
          <ul className="ap-cash-log">
            {log.map((e) => (
              <li key={e.id}>
                <time dateTime={e.at}>{fmtDateTime(e.at)}</time>
                <span className="ap-ell">{e.bookmaker}<small>{CASH_LABEL[e.kind]}</small></span>
                <span className="ap-num">
                  {e.kind === "balance" ? krFmt(e.amountKr) : krFmt(e.kind === "deposit" ? e.amountKr : -e.amountKr, true)}
                  {e.diffKr !== null && Math.abs(e.diffKr) >= 1 && <small>skiljer {signed(e.diffKr)}</small>}
                </span>
                <button className="ap-iconbtn" aria-label={`Ta bort ${CASH_LABEL[e.kind].toLowerCase()} hos ${e.bookmaker}`} onClick={() => remove(e)}>
                  <I p={IC.trash} size={13} />
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <CashDialog draft={draft} cash={data} onClose={() => setDraft(null)} onSaved={reload} />
    </>
  );
}
