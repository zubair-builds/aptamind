'use client';

import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';

export default function LoginPage() {
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    const callbackURL = searchParams.get('callbackUrl') || '/';
    const res = await fetch('/api/auth/sign-in/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'google', callbackURL }),
    });
    if (!res.ok) {
      setError('Google sign-in could not be started.');
      setSubmitting(false);
      return;
    }
    const data = (await res.json()) as { url?: string };
    if (data.url) window.location.assign(data.url);
    else {
      setError('Google sign-in did not return a redirect.');
      setSubmitting(false);
    }
  }

  return (
    <main className="panel" style={{ maxWidth: 420, margin: '10vh auto' }}>
      <h1 className="panel-title">Sign in to Aptamind</h1>
      <p>Use an approved Google account.</p>
      {error ? <p role="alert">{error}</p> : null}
      <form onSubmit={signIn}>
        <button type="submit" disabled={submitting}>
          {submitting ? 'Redirecting...' : 'Continue with Google'}
        </button>
      </form>
    </main>
  );
}
