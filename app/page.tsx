import ApprovedDashboard from '@/components/approved/ApprovedDashboard';

/** The same for every visitor, so it names no client. Sign-in and the available sources are asked for by the page (api/auth/session). */
export const dynamic = 'force-static';

/** Someone who was signed in sees an empty page, not the sign-in form, until the session is checked. */
const RETURNING = "try{if(localStorage.getItem('signed-in'))document.documentElement.classList.add('returning')}catch(e){}";

export default function Page() {
  return <><script dangerouslySetInnerHTML={{ __html: RETURNING }} /><ApprovedDashboard /></>;
}
