import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import "./NotificationsMenu.css";

type Notification = {
  id: string;
  notification_type: string;
  title: string;
  message: string | null;
  read_at: string | null;
  created_at: string;
  metadata: Record<string, unknown> | null;
};

const RECENT_DAYS = 14;

function targetFor(type: string): string {
  if (type === "availability_errors") return "/produtos?tab=disponibilidade";
  if (type.includes("coupon")) return "/cupons";
  if (type.includes("publication") || type.includes("telegram")) return "/publicacoes";
  if (type.includes("run") || type.includes("automation")) return "/automacao?tab=execucoes";
  if (type === "system") return "/automacao?tab=integracoes";
  return "/";
}

function ago(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  return `há ${Math.round(hours / 24)} d`;
}

export function NotificationsMenu({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const root = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const since = new Date(Date.now() - RECENT_DAYS * 86400000).toISOString();
    const [list, count] = await Promise.all([
      supabase.from("user_notifications").select("id,notification_type,title,message,read_at,created_at,metadata").eq("user_id", userId).gte("created_at", since).order("created_at", { ascending: false }).limit(20),
      supabase.from("user_notifications").select("id", { count: "exact", head: true }).eq("user_id", userId).is("read_at", null).gte("created_at", since),
    ]);
    if (!list.error) setItems((list.data ?? []) as Notification[]);
    if (!count.error) setUnread(count.count ?? 0);
  }, [userId]);

  useEffect(() => {
    void load();
    const channel = supabase.channel("ofertix-notifications-" + userId)
      .on("postgres_changes", { event: "*", schema: "public", table: "user_notifications", filter: "user_id=eq." + userId }, () => { void load(); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [load, userId]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (root.current && !root.current.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const markRead = async (id: string) => {
    setItems((list) => list.map((item) => (item.id === id && !item.read_at ? { ...item, read_at: new Date().toISOString() } : item)));
    setUnread((n) => Math.max(0, n - 1));
    await supabase.from("user_notifications").update({ read_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId).is("read_at", null);
  };

  const markAll = async () => {
    const now = new Date().toISOString();
    setItems((list) => list.map((item) => ({ ...item, read_at: item.read_at ?? now })));
    setUnread(0);
    await supabase.from("user_notifications").update({ read_at: now }).eq("user_id", userId).is("read_at", null);
  };

  return (
    <div className="app-popover-anchor notif-anchor" ref={root}>
      <button type="button" className={`app-icon-button${open ? " is-open" : ""}`} aria-label={unread ? `Notificações, ${unread} não lidas` : "Notificações"} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Bell size={19} />
        {unread > 0 && <span className="notif-badge">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {open && (
        <div className="notif-popover" role="dialog" aria-label="Notificações">
          <header className="notif-head">
            <strong>Notificações</strong>
            <button type="button" className="notif-markall" onClick={() => void markAll()} disabled={unread === 0}><CheckCheck size={14} /> Marcar todas como lidas</button>
          </header>
          {items.length === 0 ? (
            <p className="notif-empty">Nada de novo nos últimos {RECENT_DAYS} dias.</p>
          ) : (
            <ul className="notif-list">
              {items.map((item) => (
                <li key={item.id}>
                  <Link to={targetFor(item.notification_type)} className={`notif-item${item.read_at ? "" : " is-unread"}`} onClick={() => { void markRead(item.id); setOpen(false); }}>
                    <span className="notif-title">{item.title}</span>
                    {item.message && <span className="notif-msg">{item.message}</span>}
                    <span className="notif-time">{ago(item.created_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
