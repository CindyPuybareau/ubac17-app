"use client";

import { useEffect, useState } from "react";
import { CalendarDays, ExternalLink, Link2, Link2Off, Loader2 } from "lucide-react";
import { publicLink } from "@/lib/link-code";
import { createClient } from "@/lib/supabase/client";
import ConfirmDialog from "./confirm-dialog";
import CopyLinkButton from "./link-share-controls";

type LinkState = { status: "loading" | "error" } | { status: "ready"; code: string | null };

// Réglage Bureau : le lien du calendrier en lecture seule, pour les personnes
// extérieures au club (club_settings.shared_calendar_code, vide = coupé).
export default function SharedCalendarManager() {
  const [link, setLink] = useState<LinkState>({ status: "loading" });
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    createClient()
      .from("club_settings")
      .select("shared_calendar_code")
      .eq("id", true)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        setLink(error ? { status: "error" } : { status: "ready", code: data?.shared_calendar_code ?? null });
      });
    return () => {
      active = false;
    };
  }, []);

  async function save(code: string | null) {
    setSaving(true);
    setSaveError(null);
    // .select() : sans droit de modification, la base ne renvoie aucune
    // erreur mais aucune ligne -- à ne pas prendre pour un succès.
    const { data, error } = await createClient()
      .from("club_settings")
      .update({ shared_calendar_code: code })
      .eq("id", true)
      .select("shared_calendar_code");
    setSaving(false);
    if (error || !data?.length) {
      setSaveError("Enregistrement impossible, réessaie.");
      return;
    }
    setLink({ status: "ready", code });
    setConfirm(false);
  }

  const code = link.status === "ready" ? link.code : null;
  const url = code ? publicLink(`/calendrier/${code}`) : null;

  return (
    <div className="flex max-w-2xl flex-col gap-4 rounded-2xl border border-zinc-100 bg-white p-5 shadow-sm">
      <div className="flex flex-col gap-1">
        <p className="flex items-center gap-2 font-semibold text-zinc-900">
          <CalendarDays className="h-5 w-5 shrink-0 text-navy" />
          Calendrier partagé
        </p>
        <p className="text-sm text-zinc-600">
          Un lien à envoyer aux personnes extérieures au club (communication, photographe...). Elles voient le
          calendrier de toutes les équipes, sans compte et sans pouvoir rien modifier.
        </p>
        <p className="text-sm text-zinc-600">
          Jamais visibles : les membres, les présences, les consignes et les réunions du Bureau ou des coachs. Les
          titres des événements, eux, s&apos;affichent tels quels.
        </p>
        <p className="text-sm text-zinc-600">Ce lien ne change jamais tout seul : il marche tant que le Bureau ne le coupe pas.</p>
      </div>

      {link.status === "loading" && <Loader2 className="h-5 w-5 animate-spin text-zinc-400" aria-label="Chargement" />}
      {link.status === "error" && (
        <p className="text-sm text-red-600">Impossible de lire le lien pour le moment. Recharge la page.</p>
      )}

      {link.status === "ready" && !url && (
        <button
          type="button"
          onClick={() => save(crypto.randomUUID())}
          disabled={saving}
          className="flex w-fit items-center gap-1.5 rounded-full bg-ubac-yellow px-4 py-2 text-sm font-semibold text-navy transition-colors hover:bg-ubac-yellow-dark disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
          Créer le lien
        </button>
      )}

      {url && (
        <>
          <p className="break-all rounded-lg bg-zinc-50 px-3 py-2 text-xs text-zinc-600">{url}</p>
          <div className="flex flex-wrap items-center gap-2">
            <CopyLinkButton label="Copier le lien" getLink={() => url} />
            <a
              href={`/calendrier/${code}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 rounded-full border border-zinc-200 px-3.5 py-1.5 text-xs font-semibold text-zinc-600 transition-colors hover:bg-zinc-50"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Voir la page
            </a>
            <button
              type="button"
              onClick={() => setConfirm(true)}
              className="flex items-center gap-1.5 rounded-full border border-red-200 px-3.5 py-1.5 text-xs font-semibold text-red-600 transition-colors hover:bg-red-50"
            >
              <Link2Off className="h-3.5 w-3.5" />
              Couper le lien
            </button>
          </div>
        </>
      )}
      {saveError && !confirm && <p className="text-sm text-red-600">{saveError}</p>}

      <ConfirmDialog
        open={confirm}
        title="Couper le lien ?"
        message="Toutes les personnes qui ont ce lien perdront l'accès au calendrier, tout de suite et pour de bon. Pour leur redonner l'accès, il faudra créer un nouveau lien et le leur renvoyer."
        confirmLabel="Couper"
        pending={saving}
        error={saveError}
        onConfirm={() => save(null)}
        onCancel={() => {
          setConfirm(false);
          setSaveError(null);
        }}
      />
    </div>
  );
}
