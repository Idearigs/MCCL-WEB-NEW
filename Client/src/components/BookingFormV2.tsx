import React, { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { T, FONT_DISPLAY, FONT_BODY } from "./home-v2/tokens";
import API_BASE_URL from "../config/api";
import { WATCHES_ENABLED } from "../config/features";

/**
 * Appointment request form for /book-appointment (every "Book an appointment" button lands here,
 * at #book). It posts to POST /contact with subject "appointment"; the API emails the request
 * to the shop's inbox and sends the customer a copy that says it is not confirmed until the shop
 * replies. The shop opens Monday to Saturday, 9:30 am to 5:00 pm, so Sundays and past dates are
 * refused here and again on the server.
 * ?service=bespoke|rings|repairs|valuations|watches preselects the service.
 */

const SERVICES: { value: string; label: string }[] = [
  { value: "bespoke", label: "Bespoke consultation" },
  { value: "rings", label: "Engagement or wedding rings" },
  { value: "repairs", label: "Jewellery repair" },
  { value: "valuations", label: "Valuation" },
  { value: "watches", label: WATCHES_ENABLED ? "Watches" : "Watch repair" },
  { value: "other", label: "Something else" },
];

const SLOTS = ["09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00", "16:30"];
const slotLabel = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};

// Dates as YYYY-MM-DD in UK time, so "tomorrow" is right whatever the visitor's clock says.
const ukDate = (offsetDays: number) => {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
};
const isSunday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay() === 0;
const longDate = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });

const CSS = `
  .bk { scroll-margin-top: calc(var(--v2nav-h, 113px) + 24px); margin: 4px 0 clamp(30px, 3.4vw, 44px); padding: clamp(24px, 3vw, 40px); background: #FFFFFF; border: 1px solid ${T.ruleStrong}; font-family: ${FONT_BODY}; color: ${T.text}; }
  .bk-h { font-family: ${FONT_DISPLAY}; font-weight: 400; font-size: clamp(24px, 2.4vw, 30px); line-height: 1.2; margin: 0 0 8px; }
  .bk-sub { font-size: 15px; line-height: 1.7; color: ${T.textMuted}; margin: 0 0 26px; }
  .bk-label { display: block; font-size: 13px; color: ${T.text}; margin-bottom: 7px; }
  .bk-label em { font-style: normal; color: ${T.textMuted}; }
  .bk-input { display: block; width: 100%; height: 52px; padding: 0 15px; background: #FFFFFF; border: 1px solid ${T.ruleStrong}; border-radius: 0; outline: none; color: ${T.text}; font-family: ${FONT_BODY}; font-size: 16px; transition: border-color 0.2s ease; -webkit-appearance: none; appearance: none; }
  select.bk-input { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath d='M1 1l5 5 5-5' fill='none' stroke='%231a1a1a' stroke-width='1.3'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 15px center; padding-right: 40px; }
  textarea.bk-input { height: auto; min-height: 110px; padding: 14px 15px; line-height: 1.6; resize: vertical; }
  .bk-input::placeholder { color: #8E897E; }
  .bk-input:hover { border-color: #B5A990; }
  .bk-input:focus { border-color: ${T.text}; }
  .bk-input[aria-invalid="true"] { border-color: #B4533F; }
  .bk-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 24px; }
  .bk-chip { display: inline-flex; align-items: center; min-height: 42px; padding: 8px 16px; cursor: pointer; background: transparent; border: 1px solid ${T.line}; font-family: ${FONT_BODY}; font-size: 14px; color: ${T.text}; text-align: left; transition: border-color 0.2s ease; }
  .bk-chip:hover { border-color: ${T.ruleStrong}; }
  .bk-chip[aria-pressed="true"] { border-color: ${T.text}; box-shadow: inset 0 0 0 1px ${T.text}; }
  .bk-two { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; margin-bottom: 18px; }
  .bk-note { margin: 7px 0 0; font-size: 13px; color: #8F3222; }
  .bk-error { margin: 0 0 18px; padding: 14px 16px; background: #FBEDEA; border: 1px solid #E4C4BD; font-size: 14px; line-height: 1.6; color: #8F3222; }
  .bk-btn { display: inline-block; width: 100%; padding: 17px 30px; background: ${T.ink}; color: ${T.cream}; border: 0; cursor: pointer; font-family: ${FONT_BODY}; font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; transition: background 0.3s ease; }
  .bk-btn:hover { background: ${T.text}; }
  .bk-btn:disabled { opacity: 0.6; cursor: default; }
  .bk-fine { margin: 14px 0 0; font-size: 13px; line-height: 1.6; color: ${T.textMuted}; text-align: center; }
  .bk-done { text-align: center; padding: clamp(10px, 2vw, 24px) 0; }
  .bk-done p { font-size: 15.5px; line-height: 1.75; margin: 0 0 12px; }
  .bk-again { background: none; border: 0; border-bottom: 1px solid ${T.ruleStrong}; padding: 0 0 4px; cursor: pointer; font-family: ${FONT_BODY}; font-size: 11.5px; letter-spacing: 0.12em; text-transform: uppercase; color: ${T.text}; }
  @media (max-width: 560px) { .bk-two { grid-template-columns: 1fr; } }
`;

const initialService = () => {
  if (typeof window === "undefined") return "bespoke";
  const want = new URLSearchParams(window.location.search).get("service");
  return SERVICES.some((s) => s.value === want) ? (want as string) : "bespoke";
};

const BookingFormV2 = (): JSX.Element => {
  const empty = useMemo(() => ({ service: initialService(), date: "", time: "", name: "", phone: "", email: "", message: "" }), []);
  const [form, setForm] = useState(empty);
  const [website, setWebsite] = useState(""); // spam trap
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<null | { date: string; time: string; service: string }>(null);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const minDate = ukDate(1);
  const maxDate = ukDate(180);
  const sunday = form.date !== "" && isSunday(form.date);

  // Buttons elsewhere link to /book-appointment#book: land on the form, below the fixed header
  // (also when the visitor is already on this page and uses the header link again).
  const location = useLocation();
  useEffect(() => {
    if (location.hash !== "#book") return;
    const t = window.setTimeout(() => document.getElementById("book")?.scrollIntoView({ block: "start" }), 150);
    return () => window.clearTimeout(t);
  }, [location.key, location.hash]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    if (sunday) { setError("We are closed on Sundays. Please choose another day."); return; }
    setSending(true); setError("");
    try {
      const r = await fetch(`${API_BASE_URL}/contact`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, subject: "appointment", website }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.success) throw new Error(d.message || "");
      setSent({ date: form.date, time: form.time, service: SERVICES.find((s) => s.value === form.service)?.label || "" });
    } catch (err) {
      setError(`${(err as Error).message || "We could not send your request just now."} Please try again, or call us on 0115 925 7552.`);
    } finally {
      setSending(false);
    }
  };

  return (
    <div id="book" className="bk" data-bookform>
      <style>{CSS}</style>
      {sent ? (
        <div className="bk-done" role="status">
          <h2 className="bk-h">Thank you. We have your request.</h2>
          <p>You asked for <b>{longDate(sent.date)} at {slotLabel(sent.time)}</b>{sent.service ? <> ({sent.service})</> : null}.</p>
          <p style={{ color: T.textMuted }}>This is not confirmed yet. We will be in touch within one working day to confirm the time, or to offer another if it is taken. A copy is on its way to your email.</p>
          <button type="button" className="bk-again" onClick={() => { setSent(null); setForm(empty); }}>Request another appointment</button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate={false}>
          <h2 className="bk-h">Request an appointment</h2>
          <p className="bk-sub">Choose a day and time that suits you. We will confirm by phone or email within one working day.</p>

          <div className="bk-label" id="bk-service">What is it for?</div>
          <div className="bk-chips" role="group" aria-labelledby="bk-service">
            {SERVICES.map((s) => (
              <button type="button" key={s.value} className="bk-chip" aria-pressed={form.service === s.value} onClick={() => set("service", s.value)}>{s.label}</button>
            ))}
          </div>

          <div className="bk-two">
            <div>
              <label className="bk-label" htmlFor="bk-date">Preferred date</label>
              <input id="bk-date" className="bk-input" type="date" required min={minDate} max={maxDate} value={form.date} aria-invalid={sunday} aria-describedby={sunday ? "bk-date-note" : undefined} onChange={(e) => set("date", e.target.value)} />
              {sunday && <p id="bk-date-note" className="bk-note">We are closed on Sundays. Please choose Monday to Saturday.</p>}
            </div>
            <div>
              <label className="bk-label" htmlFor="bk-time">Preferred time</label>
              <select id="bk-time" className="bk-input" required value={form.time} onChange={(e) => set("time", e.target.value)}>
                <option value="" disabled>Choose a time</option>
                {SLOTS.map((s) => <option key={s} value={s}>{slotLabel(s)}</option>)}
              </select>
            </div>
          </div>

          <div className="bk-two">
            <div>
              <label className="bk-label" htmlFor="bk-name">Name</label>
              <input id="bk-name" className="bk-input" required autoComplete="name" value={form.name} onChange={(e) => set("name", e.target.value)} />
            </div>
            <div>
              <label className="bk-label" htmlFor="bk-tel">Telephone</label>
              <input id="bk-tel" className="bk-input" type="tel" required autoComplete="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} />
            </div>
          </div>

          <div style={{ marginBottom: 18 }}>
            <label className="bk-label" htmlFor="bk-email">Email</label>
            <input id="bk-email" className="bk-input" type="email" required autoComplete="email" placeholder="you@example.com" value={form.email} onChange={(e) => set("email", e.target.value)} />
          </div>

          <div style={{ marginBottom: 24 }}>
            <label className="bk-label" htmlFor="bk-notes">Anything we should know? <em>(optional)</em></label>
            <textarea id="bk-notes" className="bk-input" rows={4} placeholder="For example: a ring you saw on the website, a stone you own, or the piece you would like repaired or valued." value={form.message} onChange={(e) => set("message", e.target.value)} />
          </div>

          {/* Spam trap: hidden from people, often filled in by bots */}
          <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" value={website} onChange={(e) => setWebsite(e.target.value)}
            style={{ position: "absolute", left: "-10000px", width: 1, height: 1, opacity: 0 }} />

          {error && <p role="alert" className="bk-error">{error}</p>}

          <button type="submit" className="bk-btn" disabled={sending}>{sending ? "Sending…" : "Request appointment"}</button>
          <p className="bk-fine">Open Monday to Saturday, 9:30 am to 5:00 pm. Walk-ins are always welcome.</p>
        </form>
      )}
    </div>
  );
};

export default BookingFormV2;
