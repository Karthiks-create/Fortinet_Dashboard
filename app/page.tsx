import type { Metadata } from 'next';
import { cache } from 'react';
import ApprovedDashboard from '@/components/approved/ApprovedDashboard';
import { getSession } from '@/lib/auth';
import { providerAvailability } from '@/lib/provider-access';

export const dynamic = 'force-dynamic';

const signedIn = cache(() => getSession().catch(() => false));

/** The client is named only to signed-in users; everyone else gets the general title from the layout. */
export async function generateMetadata(): Promise<Metadata> {
  return await signedIn() ? { title: 'Fortinet SEO & Marketing Intelligence' } : {};
}

export default async function Page() {
  return <ApprovedDashboard initialAuthenticated={await signedIn()} providers={providerAvailability()} />;
}
