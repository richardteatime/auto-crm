"use client";

import { Suspense, useState, FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Eye, EyeOff, Loader2, AlertCircle, CheckCircle2 } from "lucide-react";
import { AuthField, AuthLayout, authInputClass } from "@/components/auth/AuthLayout";
import { cn } from "@/lib/utils";

function ResetForm() {
  const token = useSearchParams().get("t") || "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (password.length < 8) return setError("La nuova password deve avere almeno 8 caratteri");
    if (password !== confirm) return setError("Le due password non coincidono");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPassword: password }),
      });
      const data = await res.json();
      if (!data.success) setError(data.error || "Qualcosa è andato storto");
      else setDone(true);
    } catch {
      setError("Impossibile connettersi al server");
    } finally {
      setLoading(false);
    }
  }

  if (!token) {
    return (
      <>
        <h1 className="text-[28px] font-extrabold tracking-tight">Link non valido</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">Apri il link dalla mail, oppure chiedine uno nuovo.</p>
        <Link href="/forgot-password" className="mt-6 inline-block text-sm font-semibold text-primary">Chiedi un nuovo link</Link>
      </>
    );
  }

  if (done) {
    return (
      <>
        <h1 className="text-[28px] font-extrabold tracking-tight">Password cambiata</h1>
        <div className="mt-6 flex items-start gap-2.5 rounded-lg border border-primary/30 bg-primary/8 px-3.5 py-3 text-sm" role="status">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
          Fatto. Ora entra con la nuova password.
        </div>
        <Link href="/login" className="group mt-2 inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-[15px] font-semibold text-primary-foreground shadow-card transition-all hover:brightness-110 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/25 disabled:pointer-events-none disabled:opacity-60 mt-6">Vai all&apos;accesso</Link>
      </>
    );
  }

  return (
    <>
      <h1 className="text-[28px] font-extrabold tracking-tight">Nuova password</h1>
      <p className="mt-1.5 text-sm text-muted-foreground">Scegli la password che userai da ora in poi (almeno 8 caratteri).</p>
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
        <AuthField id="password" label="Nuova password">
          <div className="relative">
            <input
              id="password"
              type={show ? "text" : "password"}
              autoComplete="new-password"
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={cn(authInputClass, "pr-11")}
              placeholder="••••••••"
            />
            <button
              type="button"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? "Nascondi password" : "Mostra password"}
              className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
            >
              {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </AuthField>
        <AuthField id="confirm" label="Ripeti la password">
          <input
            id="confirm"
            type={show ? "text" : "password"}
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={authInputClass}
            placeholder="••••••••"
          />
        </AuthField>
        <button type="submit" disabled={loading} className="group mt-2 inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-[15px] font-semibold text-primary-foreground shadow-card transition-all hover:brightness-110 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/25 disabled:pointer-events-none disabled:opacity-60">
          {loading ? <Loader2 className="size-4 animate-spin" /> : null}
          {loading ? "Salvataggio…" : "Salva la nuova password"}
        </button>
      </form>
      <p className="mt-8 text-center text-sm">
        <Link href="/login" className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-3.5" />
          Torna all&apos;accesso
        </Link>
      </p>
    </>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthLayout>
      <Suspense>
        <ResetForm />
      </Suspense>
    </AuthLayout>
  );
}
