import { Markdown } from "./md";
import { hush, sayAloud } from "./voice";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { add, clear, markRead, messages, mid, now, replace, unreadIn, useChats, type Chat, type Msg } from "./talk";
import { mainPc, nodesForEye, useHub } from "./hub";
import { Icon } from "./icons";
import { call, why } from "./nodes";
import { invoke } from "@tauri-apps/api/core";
import { haptic } from "./ui";
import { L, lang, locale, uk } from "./lang";

const eyeAsk = () =>
  uk()
    ? ["Що зараз удома?", "Що було вночі?", "Що буде далі?", "Чи хтось ліз у мережу?", "Хто зараз у мережі?", "Що сталося за тиждень?"]
    : ["What is up at home now?", "What happened at night?", "What is coming next?", "Did anyone try to get into the network?", "Who is on the network now?", "What happened this week?"];

const time = (at: number) => new Date(at * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
const dayOf = (at: number) => {
  const d = new Date(at * 1000);
  const today = new Date();
  const y = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return L("Сьогодні", "Today");
  if (d.toDateString() === y.toDateString()) return L("Учора", "Yesterday");
  return d.toLocaleDateString(locale(), { day: "numeric", month: "long" });
};
const short = (at: number) => (new Date(at * 1000).toDateString() === new Date().toDateString() ? time(at) : new Date(at * 1000).toLocaleDateString(locale(), { day: "numeric", month: "short" }));

function Avatar({ chat }: { chat: Chat }) {
  return <div className={`avatar ${chat.kind}`}>{chat.kind === "eye" ? <Icon name="eye" /> : chat.kind === "server" ? <Icon name="server" /> : chat.kind === "pc" ? <Icon name="pc" /> : chat.name.slice(0, 1).toUpperCase()}</div>;
}

/** Every conversation of the home, newest first. */
export function useChatList(): Chat[] {
  const s = useHub();
  useChats();
  const list: Chat[] = [{ id: "eye", kind: "eye", name: L("Око", "The Eye") }];
  for (const n of s.nodes) list.push({ id: `${n.kind === "linux" ? "server" : "pc"}:${n.id}`, kind: n.kind === "linux" ? "server" : "pc", name: n.name });
  for (const p of s.phones) list.push({ id: `phone:${p}`, kind: "phone", name: p });
  const last = (c: Chat) => messages(c.id).at(-1)?.at ?? (c.kind === "eye" ? Infinity : 0);
  return list.sort((a, b) => last(b) - last(a));
}

export function Chats({ open, setOpen }: { open: string | null; setOpen: (id: string | null) => void }) {
  const list = useChatList();
  const chat = list.find((c) => c.id === open);
  if (chat) return <Conversation chat={chat} back={() => setOpen(null)} />;
  return (
    <div className="screen">
      <section className="card">
        <div className="card-head">
          <h2>{L("Розмови", "Chats")}</h2>
          <span className="muted small">{L("Удома, без сервера", "At home, no server")}</span>
        </div>
        <ul className="chat-list">
          {list.map((c) => {
            const m = messages(c.id).at(-1);
            const unread = unreadIn(c.id);
            return (
              <li key={c.id}>
                <button className="chat-row" onClick={() => setOpen(c.id)} data-chat={c.id}>
                  <Avatar chat={c} />
                  <span className="meta">
                    <b>{c.name}</b>
                    <small>{m ? (m.who === "me" ? `${L("Ти", "You")}: ${m.text}` : m.title ?? m.text) : c.kind === "eye" ? L("Запитай про дім: що зараз, що було, що буде", "Ask about the home: what is now, what was, what is coming") : c.kind === "phone" ? L("Напиши — прийде сповіщенням", "Write — it arrives as a notification") : L("Тут з'являтиметься все, що сталося", "Everything that happens shows up here")}</small>
                  </span>
                  <span className="side">
                    {m ? short(m.at) : ""}
                    {unread > 0 && <span className="unread">{unread > 99 ? "99+" : unread}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

export function Conversation({ chat, back, ask }: { chat: Chat; back: () => void; ask?: string }) {
  const s = useHub();
  useChats();
  const pc = mainPc(s);
  const [text, setText] = useState("");
  const [thinking, setThinking] = useState(false);
  // A talk by voice: the Eye answers aloud and listens again, until it is turned off or nothing is said.
  const [talking, setTalking] = useState(false);
  const [clearing, setClearing] = useState(false);
  const talkingRef = useRef(false);
  talkingRef.current = talking;
  const end = useRef<HTMLDivElement>(null);
  const list = messages(chat.id);
  const node = s.nodes.find((n) => chat.id.endsWith(n.id));
  const canWrite = chat.kind === "eye" ? !!pc : chat.kind === "phone" ? !!pc : chat.kind === "pc";

  useEffect(() => {
    markRead(chat.id);
  }, [chat.id, list.length]);
  // Newer browsers return a promise from scrolling: the effect must return nothing.
  useLayoutEffect(() => {
    end.current?.scrollIntoView({ behavior: list.length > 1 ? "smooth" : "auto", block: "end" });
  }, [list.length, thinking]);

  const send = async (q: string) => {
    const t = q.trim();
    if (!t || !canWrite) return;
    setText("");
    const id = mid();
    add(chat.id, [{ id, at: now(), who: "me", text: t }]);
    try {
      if (chat.kind === "eye" && pc) {
        setThinking(true);
        const r = await call<{ text: string; via: string; plans?: Msg["plan"][] }>(pc, "/ask", { question: t, nodes: nodesForEye() }, 120_000);
        add(chat.id, [{ id: mid(), at: now(), who: "them", text: r.text, plain: r.via === "rules" }, ...(r.plans ?? []).map((plan) => ({ id: mid(), at: now(), who: "them" as const, text: "", plan }))]);
        if (talkingRef.current) {
          setThinking(false);
          await sayAloud(r.text, pc);
          if (talkingRef.current) {
            const next = await speakToEye().catch(() => null);
            if (next) void send(next);
            else setTalking(false);
          }
        }
      } else if (chat.kind === "pc" && node) {
        await call(node, "/message/send", { to: "pc", text: t });
      } else if (chat.kind === "phone" && pc) {
        await call(pc, "/message/send", { to: chat.name, text: t });
      }
    } catch (e) {
      // "no-answer": the question did reach the PC, only the answer is late.
      if (!String(e).includes("no-answer")) replace(chat.id, id, { failed: true });
      if (chat.kind === "eye") add(chat.id, [{ id: mid(), at: now(), who: "event", text: why(e), level: "warn" }]);
    } finally {
      setThinking(false);
    }
  };

  // An answer tapped under the Eye's question: done on the PC, or asked of the Eye; the talk goes on.
  const answer = async (msgId: string, c: NonNullable<Msg["choices"]>[number]) => {
    replace(chat.id, msgId, { chosen: c.label });
    if (c.ask) return void send(c.ask);
    if (c.route && pc) {
      try {
        await call(pc, c.route, c.body ?? {});
        add(chat.id, [{ id: mid(), at: now(), who: "them", text: L(`Готово: «${c.label}». Якщо передумаєш — скажи мені.`, `Done: “${c.label}”. If you change your mind, tell me.`) }]);
      } catch (e) {
        replace(chat.id, msgId, { chosen: undefined });
        add(chat.id, [{ id: mid(), at: now(), who: "event", text: why(e), level: "warn" }]);
      }
    }
  };

  // A change the Eye proposed: the person's fingerprint (or PIN) first, then the PC carries it out.
  const confirm = async (m: Msg) => {
    if (!m.plan || !pc) return;
    try {
      await invoke("confirm_identity", { title: m.plan.title, subtitle: L("Підтверди, що це ти", "Confirm it is you") });
    } catch {
      return;
    }
    replace(chat.id, m.id, { planState: "busy" });
    try {
      await call(pc, "/eye/do", { skill: m.plan.skill, args: m.plan.args }, 60_000);
      haptic(20);
      replace(chat.id, m.id, { planState: "done" });
    } catch (e) {
      replace(chat.id, m.id, { planState: why(e) });
    }
  };

  // "Photo → explain": a photo (camera or gallery), its text read on the phone, then the Eye explains it.
  const [shot, setShot] = useState(false);
  const look = async (source: "camera" | "gallery") => {
    setShot(false);
    if (!pc) return;
    let p: { image: string; text: string };
    try {
      p = await invoke<{ image: string; text: string }>("photo", { source });
    } catch (e) {
      const m = String(e);
      if (m.includes("cancelled")) return;
      add(chat.id, [{ id: mid(), at: now(), who: "event", level: "warn", text: m.includes("camera-permission") ? L("Дозволь DelphEye камеру й натисни ще раз.", "Allow DelphEye the camera and tap again.") : m.includes("android-only") ? L("Фото працює в застосунку на телефоні.", "Photos work in the phone app.") : m }]);
      return;
    }
    const id = mid();
    add(chat.id, [{ id, at: now(), who: "me", text: p.text ? L("📷 Що це?", "📷 What is this?") : L("📷 Фото", "📷 A photo"), image: await thumb(p.image) }]);
    setThinking(true);
    try {
      const r = await call<{ text: string; via: string }>(pc, "/look", { image: p.image, text: p.text, en: lang() !== "uk" }, 120_000);
      add(chat.id, [{ id: mid(), at: now(), who: "them", text: r.text || L("Не зміг нічого прочитати на фото — спробуй ближче й рівніше.", "I could not read anything on it — try closer and straighter."), plain: r.via === "rules" }]);
    } catch (e) {
      const m = String(e);
      add(chat.id, [{ id: mid(), at: now(), who: "event", level: "warn", text: m.includes("no-vision") ? L("На фото немає тексту, який я можу прочитати, а модель на ПК не бачить картинок. Обери в «Око → Модель» GPT, Claude чи Gemini — тоді поясню будь-яке фото.", "There is no text I can read, and the PC's model cannot see pictures. Choose GPT, Claude or Gemini in “Eye → Model” — then I can explain any photo.") : why(e) }]);
    } finally {
      setThinking(false);
    }
  };

  // A question brought from outside (spoken to the Eye's button): asked at once.
  useEffect(() => {
    if (ask) void send(ask);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask]);
  const speak = async () => {
    const r = await speakToEye().catch(() => null);
    if (r) void send(r);
  };

  let lastDay = "";
  return (
    <div className="screen">
      <div className="chat-head">
        <button className="icon-btn" onClick={back} aria-label={L("Назад", "Back")}>
          <Icon name="back" />
        </button>
        <Avatar chat={chat} />
        <div className="who">
          <b>{chat.name}</b>
          <small>{chat.kind === "eye" ? (thinking ? L("думає…", "thinking…") : L("бачить увесь дім", "sees the whole home")) : chat.kind === "phone" ? L("телефон сім'ї", "a family phone") : node && s.live[node.id] && !s.live[node.id].lost ? L("на зв'язку", "in touch") : L("не на зв'язку", "out of touch")}</small>
        </div>
        {chat.kind === "eye" && (
          <button
            className={`icon-btn ${talking ? "on" : ""}`}
            onClick={() => {
              if (talking) {
                setTalking(false);
                hush();
              } else {
                setTalking(true);
                void speakToEye().then((q) => (q ? void send(q) : setTalking(false))).catch(() => setTalking(false));
              }
            }}
            aria-label={talking ? L("Зупинити розмову голосом", "Stop the voice talk") : L("Розмова голосом", "Talk by voice")}
            data-testid="eye-talk"
          >
            <Icon name="mic" />
          </button>
        )}
        {chat.kind === "eye" && (
          <button className={`icon-btn ${shot ? "on" : ""}`} onClick={() => setShot(!shot)} aria-label={L("Сфотографуй — поясню", "Photo — I'll explain")} data-testid="eye-photo">
            <Icon name="camera" />
          </button>
        )}
        {/* Clearing the talk: a bin, asked once more — never an "✕" that looks like closing. */}
        {list.length > 0 && (
          <button className={`icon-btn ${clearing ? "on" : ""}`} onClick={() => setClearing(!clearing)} aria-label={L("Очистити історію", "Clear the history")}>
            <Icon name="trash" />
          </button>
        )}
      </div>
      {clearing && (
        <div className="confirm clear-ask">
          <p>{L("Стерти всю цю розмову? Повернути її не вийде.", "Erase this whole conversation? It cannot be brought back.")}</p>
          <div className="actions">
            <button
              className="primary danger"
              onClick={() => {
                clear(chat.id);
                setClearing(false);
              }}
            >
              {L("Стерти", "Erase")}
            </button>
            <button onClick={() => setClearing(false)}>{L("Ні", "No")}</button>
          </div>
        </div>
      )}

      <div className="bubbles">
        {chat.kind === "eye" && list.length < 2 && (
          <div className="ask-chips" data-testid="eye-chips">
            {[
              L("Що зараз удома?", "How is the home now?"),
              L("Що було, поки мене не було?", "What happened while I was away?"),
              L("Хто в мережі?", "Who is on the network?"),
              L("Чому вилітає гра?", "Why does the game crash?"),
              L("Чи безпечний мій ПК?", "Is my PC safe?"),
              L("Чому стрибає FPS?", "Why does FPS jump?"),
            ].map((q) => (
              <button key={q} className="chip" disabled={thinking || !canWrite} onClick={() => void send(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
        {!list.length && (
          <p className="day">{chat.kind === "eye" ? L("Око відповідає лише з фактів про твій дім", "The Eye answers only from facts about your home") : chat.kind === "phone" ? L("Повідомлення прийде на телефон сповіщенням", "The message arrives on the phone as a notification") : chat.kind === "pc" ? L("Тут — усе, що сталося на цьому ПК, і твої повідомлення на його екран", "Everything that happened on this PC, and your messages to its screen") : L("Тут — усе, що сталося на сервері", "Everything that happened on the server")}</p>
        )}
        {list.map((m: Msg) => {
          const d = dayOf(m.at);
          const sep = d !== lastDay;
          lastDay = d;
          return (
            <FragmentWithDay key={m.id} day={sep ? d : null}>
              <div className={`bubble ${m.who === "me" ? "out" : m.who === "event" ? `event ${m.level ?? ""}` : "in"}`}>
                {m.image && <img className="bubble-img" src={m.image} alt="" />}
                {m.title && <b>{m.title}</b>}
                {m.title && <br />}
                {m.plan ? (
                  <span className="plan-card">
                    <b>{m.plan.title}</b>
                    {m.plan.lines.filter(Boolean).map((l) => (
                      <small key={l}>{l}</small>
                    ))}
                    {m.plan.warn && <small className="warn">{m.plan.warn}</small>}
                    {m.planState === "done" ? (
                      <span className="plan-done">✓ {L("Зроблено", "Done")}</span>
                    ) : m.planState && m.planState !== "busy" ? (
                      <span className="plan-fail">{m.planState}</span>
                    ) : (
                      <button className="plan-go" disabled={m.planState === "busy"} onClick={() => void confirm(m)}>
                        {m.planState === "busy" ? L("Виконую…", "Doing it…") : L("Підтвердити відбитком", "Confirm with fingerprint")}
                      </button>
                    )}
                  </span>
                ) : chat.kind === "eye" && m.who === "them" ? (
                  <Markdown text={m.text} />
                ) : (
                  m.text
                )}
                {m.choices && m.choices.length > 0 && (
                  <span className="answer-chips">
                    {m.choices.map((c) => (
                      <button key={c.label} className={`chip ${m.chosen === c.label ? "chosen" : ""}`} disabled={!!m.chosen || thinking} onClick={() => void answer(m.id, c)}>
                        {m.chosen === c.label ? "✓ " : ""}
                        {c.label}
                      </button>
                    ))}
                  </span>
                )}
                <span className="t">
                  {m.plain ? L("з фактів · ", "from facts · ") : ""}
                  {m.failed ? L("не надіслано · ", "not sent · ") : ""}
                  {time(m.at)}
                </span>
              </div>
            </FragmentWithDay>
          );
        })}
        {thinking && (
          <div className="bubble in typing">
            <i />
            <i />
            <i />
          </div>
        )}
        <div ref={end} />
      </div>

      {canWrite && (
        <>
          {chat.kind === "eye" && (
            <div className="suggest">
              {eyeAsk().map((q) => (
                <button key={q} disabled={thinking} onClick={() => send(q)}>
                  {q}
                </button>
              ))}
            </div>
          )}
          <form
            className="compose"
            onSubmit={(e) => {
              e.preventDefault();
              void send(text);
            }}
          >
            {shot && (
              <div className="shot-pick">
                <span>{L("Сфотографуй помилку, синій екран чи наклейку роутера — поясню.", "Photograph an error, a blue screen or a router sticker — I'll explain.")}</span>
                <button type="button" onClick={() => void look("camera")}>
                  <Icon name="camera" /> {L("Камера", "Camera")}
                </button>
                <button type="button" onClick={() => void look("gallery")}>{L("З галереї", "From the gallery")}</button>
              </div>
            )}
            <textarea
              rows={1}
              value={text}
              placeholder={chat.kind === "eye" ? L("Запитай Око…", "Ask the Eye…") : L("Повідомлення…", "Message…")}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(text);
                }
              }}
            />
            {chat.kind === "eye" && !text.trim() ? (
              <button type="button" className="primary" disabled={thinking} onClick={() => void speak()} aria-label={L("Сказати голосом", "Say it")}>
                <Icon name="mic" />
              </button>
            ) : (
              <button className="primary" disabled={!text.trim() || thinking} aria-label={L("Надіслати", "Send")}>
                <Icon name="send" />
              </button>
            )}
          </form>
        </>
      )}
    </div>
  );
}

function FragmentWithDay({ day, children }: { day: string | null; children: React.ReactNode }) {
  return (
    <>
      {day && <span className="day">{day}</span>}
      {children}
    </>
  );
}

/** A small copy of a photo for the bubble (the chat keeps it; the full one went to the PC). */
function thumb(b64: string): Promise<string> {
  return new Promise((done) => {
    const img = new Image();
    img.onload = () => {
      const k = 360 / Math.max(img.width, img.height, 1);
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * Math.min(1, k));
      c.height = Math.round(img.height * Math.min(1, k));
      c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
      done(c.toDataURL("image/jpeg", 0.7));
    };
    img.onerror = () => done("");
    img.src = `data:image/jpeg;base64,${b64}`;
  });
}

/** A spoken question: Android's own speech recognition, in the app's language. */
export async function speakToEye(): Promise<string | null> {
  const { invoke } = await import("@tauri-apps/api/core");
  const r = await invoke<{ text?: string }>("listen", { lang: lang() === "uk" ? "uk-UA" : "en-US", prompt: L("Запитай Око", "Ask the Eye") });
  return r.text?.trim() || null;
}
