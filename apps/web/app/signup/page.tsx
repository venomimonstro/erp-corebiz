"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest } from "../../lib/api";

export default function SignupPage() {
  const router = useRouter();
  const [companyName, setCompanyName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [verticalCode, setVerticalCode] = useState("");
  const [verticals, setVerticals] = useState<{ code: string; title: string }[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<{ code: string; title: string }[]>("/customization/new-company-verticals", {
      signal: controller.signal,
      cache: "no-store"
    }).then((options) => {
      setVerticals(options);
      if (options.length === 1) setVerticalCode(options[0]!.code);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "Не удалось загрузить виды бизнеса");
      }
    });
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verticalCode) return;
    setError("");
    setPending(true);

    try {
      const registration=await apiRequest<{
        auth:{
          mfaRequired:boolean;
          mfaEnabled:boolean;
          mfaVerified:boolean;
        };
      }>("/auth/register", {
        method: "POST",
        body: JSON.stringify({ companyName, email, password, verticalCode })
      });
      // Registration is committed before email delivery. Failure to send the
      // letter must not roll back an account or strand the user's onboarding.
      try {
        await apiRequest("/auth/email-verification/request", {method:"POST"});
      } catch {
        // A dedicated email settings screen explains how to resend later.
      }
      if(
        registration.auth.mfaRequired &&
        (!registration.auth.mfaEnabled || !registration.auth.mfaVerified)
      ){
        window.sessionStorage.setItem(
          "corebiz.pending_vertical",
          verticalCode
        );
        router.push("/app/settings/security?setup=mfa");
        router.refresh();
        return;
      }

      // Registration is completed before profile setup. Keep a recovery path
      // if the second request fails: never suggest the whole account failed.
      try {
        await apiRequest("/customization/business-vertical", {
          method: "PUT",
          body: JSON.stringify({ verticalCode })
        });
        window.dispatchEvent(new Event("corebiz-capabilities-changed"));
      } catch {
        router.push("/app/start?vertical=" + encodeURIComponent(verticalCode));
        router.refresh();
        return;
      }
      router.push("/app/start");
      router.refresh();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Не удалось создать аккаунт"
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
        <a className="brand" href="/">BUSINESS OS</a>
        <p className="muted">Запуск компании без внедрения</p>
        <h1>Создайте рабочее пространство</h1>

        <form onSubmit={submit} className="auth-form">
          <label>
            Компания
            <input
              value={companyName}
              onChange={(event) => setCompanyName(event.target.value)}
              placeholder="ООО Альфа"
              required
            />
          </label>

          <label>
            Чем занимается компания?
            <select value={verticalCode}
              onChange={(event) => setVerticalCode(event.target.value)}
              aria-label="Основной вид бизнеса" required>
              {verticals.length !== 1 && (
                <option value="" disabled>Выберите вашу сферу бизнеса</option>
              )}
              {verticals.map(({ code, title }) => (
                <option key={code} value={code}>{title}</option>
              ))}
            </select>
          </label>

          <label>
            Email
            <input
              autoComplete="email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>

          <label>
            Пароль
            <input
              autoComplete="new-password"
              type="password"
              minLength={12}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>

          {error ? <p className="form-error">{error}</p> : null}

          <button disabled={pending || !verticalCode} type="submit">
            {pending ? "Создаём…" : "Начать бесплатно"}
          </button>
        </form>

        <p className="auth-footer">
          Уже есть аккаунт? <a href="/login">Войти</a>
        </p>
      </section>
    </main>
  );
}
