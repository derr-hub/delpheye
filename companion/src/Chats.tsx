import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { add, clear, markRead, messages, mid, now, replace, unreadIn, useChats, type Chat, type Msg } from "./talk";
import { mainPc, nodesForEye, useHub } from "./hub";
import { Icon } from "./icons";
import { call, why } from "./nodes";

const EYE_ASK = ["Що зараз удома?", "Що було вночі?", "Що буде далі?", "Чи хтось ліз у мережу?", "Хто зараз у мережі?", "Що сталося за тиждень?"];

const time = (at: number) => new Date(at * 1000).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
const dayOf = (at: number) => {
  const d = new Date(at * 1000);
  const today = new Date();
  const y = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Сьогодні";
  if (d.toDateString() === y.toDateString()) return "Учора";
  return d.toLocaleDateString("uk-UA", { day: "numeric", month: "long" });
};
const short = (at: number) => (new Date(at * 1000).toDateString() === new Date().toDateString() ? time(at) : new Date(at * 1000).toLocaleDateString("uk-UA", { day: "numeric", month: "short" }));

function Avatar({ chat }: { chat: Chat }) {
  return <div className={`avatar ${chat.kind}`}>{chat.kind === "eye" ? <Icon name="eye" /> : chat.kind === "server" ? <Icon name="server" /> : chat.kind === "pc" ? <Icon name="pc" /> : chat.name.slice(0, 1).toUpperCase()}</div>;
}

/** Every conversation of the home, newest first. */
export function useChatList(): Chat[] {
  const s = useHub();
  useChats();
  const list: Chat[] = [{ id: "eye", kind: "eye", name: "Око" }];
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
          <h2>Розмови</h2>
          <span className="muted small">Удома, без сервера</span>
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
                    <small>{m ? (m.who === "me" ? `Ти: ${m.text}` : m.title ?? m.text) : c.kind === "eye" ? "Запитай про дім: що зараз, що було, що буде" : c.kind === "phone" ? "Напиши — прийде сповіщенням" : "Тут з'являтиметься все, що сталося"}</small>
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

function Conversation({ chat, back }: { chat: Chat; back: () => void }) {
  const s = useHub();
  useChats();
  const pc = mainPc(s);
  const [text, setText] = useState("");
  const [thinking, setThinking] = useState(false);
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
        const r = await call<{ text: string; via: string }>(pc, "/ask", { question: t, nodes: nodesForEye() }, 90_000);
        add(chat.id, [{ id: mid(), at: now(), who: "them", text: r.text, plain: r.via === "rules" }]);
      } else if (chat.kind === "pc" && node) {
        await call(node, "/message/send", { to: "pc", text: t });
      } else if (chat.kind === "phone" && pc) {
        await call(pc, "/message/send", { to: chat.name, text: t });
      }
    } catch (e) {
      replace(chat.id, id, { failed: true });
      if (chat.kind === "eye") add(chat.id, [{ id: mid(), at: now(), who: "event", text: why(e), level: "warn" }]);
    } finally {
      setThinking(false);
    }
  };

  let lastDay = "";
  return (
    <div className="screen">
      <div className="chat-head">
        <button className="icon-btn" onClick={back} aria-label="Назад">
          <Icon name="back" />
        </button>
        <Avatar chat={chat} />
        <div className="who">
          <b>{chat.name}</b>
          <small>{chat.kind === "eye" ? (thinking ? "думає…" : "бачить увесь дім") : chat.kind === "phone" ? "телефон сім'ї" : node && s.live[node.id] && !s.live[node.id].lost ? "на зв'язку" : "не на зв'язку"}</small>
        </div>
        {list.length > 0 && (
          <button className="icon-btn" onClick={() => clear(chat.id)} aria-label="Очистити історію">
            <Icon name="close" />
          </button>
        )}
      </div>

      <div className="bubbles">
        {!list.length && (
          <p className="day">{chat.kind === "eye" ? "Око відповідає лише з фактів про твій дім" : chat.kind === "phone" ? "Повідомлення прийде на телефон сповіщенням" : chat.kind === "pc" ? "Тут — усе, що сталося на цьому ПК, і твої повідомлення на його екран" : "Тут — усе, що сталося на сервері"}</p>
        )}
        {list.map((m: Msg) => {
          const d = dayOf(m.at);
          const sep = d !== lastDay;
          lastDay = d;
          return (
            <FragmentWithDay key={m.id} day={sep ? d : null}>
              <div className={`bubble ${m.who === "me" ? "out" : m.who === "event" ? `event ${m.level ?? ""}` : "in"}`}>
                {m.title && <b>{m.title}</b>}
                {m.title && <br />}
                {m.text}
                <span className="t">
                  {m.plain ? "з фактів · " : ""}
                  {m.failed ? "не надіслано · " : ""}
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
              {EYE_ASK.map((q) => (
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
            <textarea
              rows={1}
              value={text}
              placeholder={chat.kind === "eye" ? "Запитай Око…" : "Повідомлення…"}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(text);
                }
              }}
            />
            <button className="primary" disabled={!text.trim() || thinking} aria-label="Надіслати">
              <Icon name="send" />
            </button>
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
