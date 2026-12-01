"use client";

import { useState, FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2, AlertCircle, MailCheck } from "lucide-react";
import { AuthField, AuthLayout, authInputClass } from "@/components/auth/AuthLayout";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/forgot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!data.success) setError(data.error || "Qualcosa è andato storto");
      else setSent(true);
    } catch {
      setError("Impossibile connettersi al server");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthLayout>
      <h1 className="text-[28px] font-extrabold tracking-tight">Password dimenticata</h1>
      {sent ? (
        <div className="mt-8 space-y-4">
          <div className="flex items-start gap-2.5 rounded-lg border border-primary/30 bg-primary/8 px-3.5 py-3 text-sm" role="status">
            <MailCheck className="mt-0.5 size-4 shrink-0" />
            <span>
              Se <strong>{email}</strong> ha un account nel CRM, ti abbiamo mandato una mail con il link per scegliere la nuova
              password. Il link vale 1 ora. Controlla anche lo spam.
            </span>
          </div>
        </div>
      ) : (
        <>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Scrivi l&apos;email con cui entri nel CRM: ti mandiamo un link per sceglierne una nuova.
          </p>
          <form onSubmit={handleSubmit} className="mt-8 space-y-4">
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/8 px-3.5 py-3 text-sm text-destructive"
              >
                <AlertCircle className="mt-0.5 size-4 shrink-0" />
                {error}
              </div>
            )}
            <AuthField id="email" label="Email">
              <input
                id="email"
                type="email"
                autoComplete="email"
                inputMode="email"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={authInputClass}
                placeholder="nome@sarconx.com"
              />
            </AuthField>
            <button type="submit" disabled={loading} className="group mt-2 inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-[15px] font-semibold text-primary-foreground shadow-card transition-all hover:brightness-110 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/25 disabled:pointer-events-none disabled:opacity-60">
              {loading ? <Loader2 className="size-4 animate-spin" /> : null}
              {loading ? "Invio in corso…" : "Mandami il link"}
            </button>
          </form>
        </>
      )}
      <p className="mt-8 text-center text-sm">
        <Link href="/login" className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-3.5" />
          Torna all&apos;accesso
        </Link>
      </p>
    </AuthLayout>
  );
}
