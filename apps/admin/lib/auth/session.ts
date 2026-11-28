import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';

export async function requireUserSession(callbackUrl = '/') {
  const jar = await cookies();
  const hasSession = jar.has('better-auth.session_token') || jar.has('__Secure-better-auth.session_token');
  if (!hasSession) redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);

  const requestHeaders = await headers();
  const { getAuth } = await import('@aptamind/identity/better-auth');
  const auth = await getAuth();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session?.session || !session.user) {
    redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  }
  return session;
}
