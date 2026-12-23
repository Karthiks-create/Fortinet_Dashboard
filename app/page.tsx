import ApprovedDashboard from '@/components/approved/ApprovedDashboard';
import { getSession } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export default async function Page() {
  return <ApprovedDashboard initialAuthenticated={await getSession().catch(() => false)} />;
}
