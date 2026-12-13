/**
 * The Eye's answers as a page, not a run of text (1.0.1): headings, lists (nested, numbered), quotes, tables,
 * code with a copy button, rules, and small charts from a ```chart block. No library and no raw HTML: every
 * piece becomes a React element, so a model's answer can never inject markup.
 *
 * The same file lives in the phone app (companion/src/md.tsx); styles are the `md-*` classes in each app's CSS.
 */
import { Fragment, useState, type ReactNode } from "react";

type Block =
  | { k: "h"; level: number; text: string }
  | { k: "p"; text: string }
  | { k: "hr" }
  | { k: "quote"; text: string }
  | { k: "code"; lang: string; text: string }
  | { k: "table"; head: string[]; align: ("left" | "center" | "right")[]; rows: string[][] }
  | { k: "list"; items: Item[]; ordered: boolean; start: number };

interface Item {
  text: string;
  children: Item[];
  ordered: boolean;
}

const LIST = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
const isRule = (l: string) => /^\s*([-*_])(\s*\1){2,}\s*$/.test(l);
const isDivider = (l: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(l) && l.includes("|");

/** Splits Markdown text into blocks. */
export function parse(src: string): Block[] {
  const lines = src.replace(/\r/g, "").split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) {
      i++;
      continue;
    }
    const fence = l.match(/^\s*(```|~~~)\s*([\w-]*)/);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      out.push({ k: "code", lang: fence[2].toLowerCase(), text: body.join("\n") });
      continue;
    }
    const h = l.match(/^\s*(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      out.push({ k: "h", level: h[1].length, text: h[2] });
      i++;
      continue;
    }
    if (isRule(l)) {
      out.push({ k: "hr" });
      i++;
      continue;
    }
    if (/^\s*>/.test(l)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push({ k: "quote", text: body.join("\n") });
      continue;
    }
    if (l.includes("|") && i + 1 < lines.length && isDivider(lines[i + 1])) {
      const head = cells(l);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "left") as "left" | "center" | "right");
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push({ k: "table", head, align, rows });
      continue;
    }
    if (LIST.test(l)) {
      const flat: { indent: number; text: string; ordered: boolean; n: number }[] = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST);
        if (m) {
          flat.push({ indent: m[1].replace(/\t/g, "    ").length, text: m[3], ordered: /\d/.test(m[2]), n: parseInt(m[2], 10) || 1 });
          i++;
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && flat.length) {
          // A wrapped line of the item above.
          flat[flat.length - 1].text += " " + lines[i].trim();
          i++;
        } else break;
      }
      const root: Item[] = [];
      const stack: { indent: number; list: Item[] }[] = [{ indent: -1, list: root }];
      for (const f of flat) {
        while (stack.length > 1 && f.indent <= stack[stack.length - 1].indent) stack.pop();
        const item: Item = { text: f.text, children: [], ordered: f.ordered };
        stack[stack.length - 1].list.push(item);
        stack.push({ indent: f.indent, list: item.children });
      }
      out.push({ k: "list", items: root, ordered: flat[0].ordered, start: flat[0].n });
      continue;
    }
    const body: string[] = [];
    while (i < lines.length && lines[i].trim() && !LIST.test(lines[i]) && !/^\s*(#{1,6}\s|>|```|~~~)/.test(lines[i]) && !isRule(lines[i]) && !(lines[i].includes("|") && i + 1 < lines.length && isDivider(lines[i + 1]))) body.push(lines[i++].trim());
    out.push({ k: "p", text: body.join(" ") });
  }
  return out;
}

/** Bold, italic, strikethrough and `code` inside a line. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+?\*\*|__[^_]+?__)|(~~[^~]+?~~)|(\*[^*\s][^*]*?\*|(?<![\w])_[^_\s][^_]*?_(?![\w]))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const s = m[0];
    if (m[1]) out.push(<code key={n++} className="md-code">{s.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={n++}>{inline(s.slice(2, -2))}</strong>);
    else if (m[3]) out.push(<s key={n++} className="md-strike">{inline(s.slice(2, -2))}</s>);
    else out.push(<em key={n++}>{inline(s.slice(1, -1))}</em>);
    last = m.index + s.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function List({ items, ordered, start }: { items: Item[]; ordered: boolean; start?: number }) {
  const body = items.map((it, k) => (
    <li key={k}>
      {inline(it.text)}
      {it.children.length > 0 && <List items={it.children} ordered={it.children[0].ordered} />}
    </li>
  ));
  return ordered ? (
    <ol className="md-ol" start={start}>
      {body}
    </ol>
  ) : (
    <ul className="md-ul">{body}</ul>
  );
}

function Code({ text, lang }: { text: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="md-pre">
      <div className="md-pre-bar">
        <span>{lang || "text"}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? "✓" : "⧉"}
        </button>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  );
}

interface ChartSpec {
  type?: "bar" | "line";
  title?: string;
  unit?: string;
  labels: string[];
  values: number[];
}

/** A small one-series chart from a ```chart block (JSON). Values are written beside the marks, so it reads without colour. */
function Chart({ spec }: { spec: ChartSpec }) {
  const values = spec.values.slice(0, 24).map((v) => (Number.isFinite(v) ? v : 0));
  const labels = spec.labels.slice(0, values.length).map(String);
  const unit = spec.unit ? (spec.unit === "%" ? "%" : ` ${spec.unit}`) : "";
  const max = Math.max(...values, 0) || 1;
  const fmt = (v: number) => (Math.abs(v) >= 100 ? Math.round(v).toString() : (Math.round(v * 10) / 10).toString()) + unit;
  if (spec.type === "line" && values.length > 1) {
    const W = 320;
    const H = 120;
    const min = Math.min(...values, 0);
    const y = (v: number) => H - 14 - ((v - min) / (max - min || 1)) * (H - 30);
    const x = (k: number) => 8 + (k * (W - 16)) / (values.length - 1);
    const d = values.map((v, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    return (
      <figure className="md-chart">
        {spec.title && <figcaption>{spec.title}</figcaption>}
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={spec.title ?? "chart"}>
          <line x1="8" x2={W - 8} y1={H - 14} y2={H - 14} className="md-axis" />
          <path d={d} className="md-line" />
          {values.map((v, k) => (
            <circle key={k} cx={x(k)} cy={y(v)} r="3" className="md-dot">
              <title>{`${labels[k] ?? ""}: ${fmt(v)}`}</title>
            </circle>
          ))}
          <text x="8" y={H - 2} className="md-tick">{labels[0]}</text>
          <text x={W - 8} y={H - 2} textAnchor="end" className="md-tick">{labels[labels.length - 1]}</text>
          <text x={x(values.length - 1)} y={y(values[values.length - 1]) - 7} textAnchor="end" className="md-val">{fmt(values[values.length - 1])}</text>
        </svg>
      </figure>
    );
  }
  return (
    <figure className="md-chart">
      {spec.title && <figcaption>{spec.title}</figcaption>}
      <div className="md-bars" role="img" aria-label={spec.title ?? "chart"}>
        {values.map((v, k) => (
          <Fragment key={k}>
            <span className="md-bar-label">{labels[k]}</span>
            <span className="md-bar-track">
              <span className="md-bar" style={{ width: `${Math.max(2, (Math.max(v, 0) / max) * 100)}%` }} />
            </span>
            <span className="md-bar-val">{fmt(v)}</span>
          </Fragment>
        ))}
      </div>
    </figure>
  );
}

function chartOf(text: string): ChartSpec | null {
  try {
    const j = JSON.parse(text) as ChartSpec;
    return Array.isArray(j.labels) && Array.isArray(j.values) && j.values.length ? j : null;
  } catch {
    return null;
  }
}

/** Renders Markdown text as the Eye's answer. */
export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const blocks = parse(text);
  return (
    <div className={`md ${className}`}>
      {blocks.map((b, i) => {
        switch (b.k) {
          case "h":
            return b.level <= 1 ? <h3 key={i} className="md-h1">{inline(b.text)}</h3> : b.level === 2 ? <h4 key={i} className="md-h2">{inline(b.text)}</h4> : <h5 key={i} className="md-h3">{inline(b.text)}</h5>;
          case "p":
            return <p key={i}>{inline(b.text)}</p>;
          case "hr":
            return <hr key={i} className="md-hr" />;
          case "quote":
            return (
              <blockquote key={i} className="md-quote">
                <Markdown text={b.text} />
              </blockquote>
            );
          case "code": {
            const chart = b.lang === "chart" ? chartOf(b.text) : null;
            return chart ? <Chart key={i} spec={chart} /> : <Code key={i} text={b.text} lang={b.lang} />;
          }
          case "table":
            return (
              <div key={i} className="md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>
                      {b.head.map((c, k) => (
                        <th key={k} style={{ textAlign: b.align[k] ?? "left" }}>{inline(c)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, n) => (
                      <tr key={n}>
                        {b.head.map((_, k) => (
                          <td key={k} style={{ textAlign: b.align[k] ?? "left" }}>{inline(r[k] ?? "")}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "list":
            return <List key={i} items={b.items} ordered={b.ordered} start={b.start} />;
        }
      })}
    </div>
  );
}

/** The rules every model gets: how to lay an answer out (the app renders all of it). */
export const MARKDOWN_RULES = [
  "Format every answer in Markdown so it reads like a well-made page, never one run of text:",
  "- Start with the short answer in one sentence; for anything longer split it into blocks with ## headings (### inside them).",
  "- **Bold** the key facts and numbers, *italic* for examples and remarks, ~~strikethrough~~ for what is no longer true.",
  "- Lists: '- ' for items without order, '1. ' for steps; nest with 2 spaces. One item per line.",
  "- '> ' for an important warning or the conclusion.",
  "- Tables (| a | b | with a |---| line) for comparisons, several devices or values side by side.",
  "- `inline code` only for commands, settings, file and program names — never for numbers, percents or temperatures (those are **bold**); ``` blocks for longer text or scripts.",
  "- --- between two big topics.",
  '- For numbers over time or several values to compare, add a chart block: ```chart then JSON {"type":"bar" or "line","title":"…","unit":"…","labels":[…],"values":[…]} then ```. Only with real numbers from the facts.',
  "Keep it short: a short question gets 1-3 lines, not headings.",
].join("\n");
