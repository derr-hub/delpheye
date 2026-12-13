import { Component, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import i18n from "../i18n";

/**
 * A fuse around one page (1.1): if a page breaks while drawing, only that page shows a plain message with a
 * way to try again — the window, the side panel and the Eye keep working. The error goes to DelphEye's own
 * log, so the Eye's self-check sees it and can send it to the maker (with the person's consent).
 */
export class PageGuard extends Component<{ page: string; children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };

  static getDerivedStateFromError(e: unknown) {
    return { error: String(e instanceof Error ? e.message : e).slice(0, 200) };
  }

  componentDidCatch(e: unknown) {
    const message = `page ${this.props.page} broke: ${String(e instanceof Error ? e.stack ?? e.message : e).slice(0, 600)}`;
    console.error(message);
    if ("__TAURI_INTERNALS__" in window) invoke("log_error", { message }).catch(() => {});
  }

  componentDidUpdate(prev: { page: string }) {
    // Another page: a fresh start.
    if (prev.page !== this.props.page && this.state.error) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    const uk = i18n.language.startsWith("uk");
    return (
      <div className="mx-auto mt-16 max-w-md rounded-card border border-line bg-surface p-6 text-center" data-testid="page-broke">
        <p className="text-[1rem] font-semibold">{uk ? "Ця сторінка не відкрилась" : "This page did not open"}</p>
        <p className="mt-2 text-[0.8125rem] leading-relaxed text-muted">
          {uk ? "Решта DelphEye працює. Спробуй ще раз; якщо повториться — спитай Око «чи все гаразд з DelphEye?», і воно надішле звіт розробнику." : "The rest of DelphEye works. Try again; if it happens again, ask the Eye “is DelphEye all right?” and it will send a report to the maker."}
        </p>
        <p className="mt-2 break-words font-mono text-[0.6875rem] text-muted">{this.state.error}</p>
        <button onClick={() => this.setState({ error: null })} className="mt-4 rounded-lg bg-accent px-4 py-2 text-[0.8125rem] font-medium text-bg">
          {uk ? "Спробувати ще" : "Try again"}
        </button>
      </div>
    );
  }
}
