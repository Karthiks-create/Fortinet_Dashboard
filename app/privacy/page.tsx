import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { LeadWalnutLogo } from '@/components/BrandLogo';

/**
 * Public by design: Google's consent screen links here, so this page is served without a session.
 * It contains text only and reads no client data. Every statement describes what the code does;
 * change it together with the retention settings, the AI provider or the data sources.
 */
export const dynamic = 'force-static';
export const metadata: Metadata = {
  title: 'Privacy Policy | LeadWalnut Reporting Dashboard',
  description: 'How the LeadWalnut Reporting Dashboard accesses, uses, stores, shares and deletes data, including Google user data.',
};

/** Supplied by the operator. */
const DETAILS = {
  organization: 'Data Driven services',
  contactEmail: 'datadriven.hostinger@gmail.com',
  lastUpdated: 'December 23, 2026',
};

const link = 'font-semibold text-[#176655] underline underline-offset-2 hover:text-pine';
const Contact = () => <a className={`${link} break-words`} href={`mailto:${DETAILS.contactEmail}`}>{DETAILS.contactEmail}</a>;
const External = ({ href, children }: { href: string; children: ReactNode }) => <a className={link} href={href} rel="noreferrer">{children}</a>;
const List = ({ children }: { children: ReactNode }) => <ul className="list-disc space-y-1.5 pl-5 marker:text-[#176655]">{children}</ul>;
const Status = ({ planned = false }: { planned?: boolean }) => <span className={`ml-2 inline-block rounded-full px-2.5 py-0.5 align-middle font-sans text-xs font-bold ${planned ? 'bg-[#fdf0d5] text-[#7a4a08]' : 'bg-[#e8f6f0] text-[#176655]'}`}>{planned ? 'Planned' : 'In use'}</span>;

const RETENTION: [string, string][] = [
  ['Search Console data in server memory', 'Up to 30 minutes, for repeated views and follow-up questions'],
  ['Ask AI questions, answers and conversation context', 'Up to 30 minutes in Upstash Redis and server memory'],
  ['Data tables behind an Ask AI answer', 'Up to 60 minutes in Upstash Redis and server memory; the period restarts when a later answer uses the same data'],
  ['Index of the temporary items above (identifiers only)', 'Up to 24 hours'],
  ['Sign-in cookie', 'Up to 8 hours, or until you sign out'],
  ['Record that a session was signed out (random identifier)', 'Until that session would have expired'],
  ['Failed sign-in counter (coded form of the IP address)', '15 minutes'],
  ['AI usage records (time, model, token counts, cost and status)', 'Kept without a fixed end date to control spending. They contain no questions, answers or Google data'],
  ['Technical logs at Vercel', 'Kept for the log period that applies to our Vercel account'],
];

const SECTIONS: { id: string; title: string; planned?: boolean; status?: boolean; body: ReactNode }[] = [
  { id: 'who', title: 'Who we are and what this application does', body: <>
    <p>LeadWalnut Reporting Dashboard is a private reporting application operated by {DETAILS.organization} (&ldquo;we&rdquo;). It shows marketing teams and their clients how a website performs in search.</p>
    <p>Authorized users sign in to view charts and tables, ask questions about search performance, and download reports. The application only reads analytics data. It cannot change a website, a Search Console property or a Google Analytics property.</p>
  </> },
  { id: 'search-console', title: 'Google Search Console data', status: true, body: <>
    <p>The application reads data for the client&apos;s Search Console property through the Google Search Console API, with the read-only permission <code>webmasters.readonly</code>. It uses a Google service account that was given access to the property. Dashboard users are not asked to connect their own Google Account for this.</p>
    <p>It retrieves:</p>
    <List>
      <li>clicks, impressions, click-through rate and average position;</li>
      <li>the search queries and page addresses these figures belong to;</li>
      <li>breakdowns by date, country and device.</li>
    </List>
    <p>Search Console supplies these as totals. They do not include the names, email addresses or accounts of people who searched.</p>
  </> },
  { id: 'analytics', title: 'Google Analytics 4 data', status: true, planned: true, body: <>
    <p>This connection is not active yet. No Google Analytics data is currently accessed through this application.</p>
    <p>We plan to let an authorized person connect a Google Analytics 4 property by signing in with Google and giving consent (OAuth). We will request only the read-only permission <code>analytics.readonly</code>. We expect to use it to retrieve reporting data such as sessions, users, engagement and conversions, by date, traffic channel and landing page.</p>
    <p>Google will issue credentials for that connection, including a refresh token that lets the application retrieve reports without asking the person to sign in to Google each time. These credentials will be stored securely on the server and used only to retrieve the authorized reports. They will not be sent to the browser or to Anthropic.</p>
    <p>Before the connection is switched on, we will update this policy with the final data types, storage details and retention periods.</p>
  </> },
  { id: 'other-data', title: 'Other data we handle', body: <List>
    <li><strong>Sign-in.</strong> Access uses a shared password. We do not create personal user profiles. A cookie that is needed for sign-in keeps your session open. We do not use advertising or tracking cookies.</li>
    <li><strong>Questions.</strong> We process what you type into Ask AI, and the answers, to provide the feature and its follow-up questions. Please do not enter personal or confidential information that your question does not need.</li>
    <li><strong>Voice input.</strong> This is optional and uses your browser&apos;s own speech recognition. Depending on the browser, its provider may process the audio. The application receives the resulting text, not the audio.</li>
    <li><strong>Connection data.</strong> Our hosting provider processes IP addresses and request details to deliver the site. To limit password guessing, we count failed sign-ins using a coded form of the IP address.</li>
    <li><strong>Search market data.</strong> Some reports use stored reports from Semrush, a separate data provider. We do not send Google data to Semrush.</li>
  </List> },
  { id: 'use', title: 'How we use Google data', body: <>
    <p>We use data from Google only for features you can see in the application:</p>
    <List>
      <li>reports, charts and tables of search performance;</li>
      <li>comparisons, rankings and trends calculated from that data;</li>
      <li>answers and written insights in Ask AI;</li>
      <li>CSV, Excel and PowerPoint files that a user chooses to download.</li>
    </List>
    <p>We do not sell Google data, use it for advertising, pass it to data brokers, or use it to assess creditworthiness or for lending. We do not use it to develop, improve or train generalized or non-personalized AI or machine learning models.</p>
  </> },
  { id: 'claude', title: 'AI processing by Anthropic Claude', status: true, body: <>
    <p>Ask AI uses Claude, an AI model provided by Anthropic. Many questions are answered by our own calculations alone. When a question needs interpretation or a written insight, our server sends Anthropic:</p>
    <List>
      <li>the question;</li>
      <li>short extracts of up to the two previous exchanges in the conversation;</li>
      <li>a summary of the relevant Search Console data, which can include search queries, page addresses and their figures;</li>
      <li>for follow-up questions, the summary behind the previous answer.</li>
    </List>
    <p>This means that <strong>Google Search Console data is shared with Anthropic</strong> for this feature. Full datasets, Google credentials and the sign-in password are not sent. Anthropic handles what it receives under its own terms and its <External href="https://www.anthropic.com/legal/privacy">privacy policy</External>.</p>
    <p><strong>Google Analytics 4 data is not sent to Anthropic.</strong> After the planned connection is active, summaries of Analytics data may be processed by Claude only where the client has authorized it and Google&apos;s API Services User Data Policy, including its Limited Use requirements, permits it. This processing will stay off until both have been confirmed.</p>
    <p>AI-written text can contain mistakes, so please check important conclusions against the data shown.</p>
  </> },
  { id: 'sharing', title: 'Service providers and sharing', body: <>
    <p>We share data with the providers that run the application, only as far as each service needs it:</p>
    <List>
      <li><strong>Vercel</strong> hosts the application and processes all requests, including the Google data shown in reports. It also stores our server settings and Google service account credentials. See its <External href="https://vercel.com/legal/privacy-policy">privacy policy</External>.</li>
      <li><strong>Upstash</strong> provides the Redis database that temporarily holds Ask AI questions, answers, conversation context and data tables, which include Google data. It also holds session, sign-in protection and AI usage records. See its <External href="https://upstash.com/trust/privacy.pdf">privacy policy</External>.</li>
      <li><strong>Anthropic</strong> processes Ask AI requests as described above.</li>
      <li><strong>Google</strong> provides the reporting data. Pages also load fonts from Google Fonts, so your browser sends Google your IP address and basic browser details.</li>
    </List>
    <p>Our application server and Redis database are located in the United States (US East).</p>
    <p>Reports are visible to everyone who has access to the dashboard. People who download a report control what happens to that file. We may also disclose data when the law requires it.</p>
  </> },
  { id: 'retention', title: 'How long data is kept', body: <>
    <p>The application does not keep a permanent copy of Google Search Console data. It retrieves the data when it is needed and keeps temporary copies for these periods:</p>
    <div className="overflow-x-auto rounded-lg border border-edge">
      <table className="w-full min-w-[520px] border-collapse text-left">
        <thead className="bg-[#edf4ed]"><tr><th scope="col" className="w-1/2 px-4 py-2.5 font-semibold">Data</th><th scope="col" className="px-4 py-2.5 font-semibold">Kept for</th></tr></thead>
        <tbody>{RETENTION.map(([data, period]) => <tr key={data} className="border-t border-edge align-top"><th scope="row" className="px-4 py-2.5 font-medium">{data}</th><td className="px-4 py-2.5 text-muted">{period}</td></tr>)}</tbody>
      </table>
    </div>
    <p>Signing out also removes your session&apos;s Ask AI data from Upstash Redis. If that removal fails, the data expires at the times above. Copies held briefly in server memory expire on the same schedule. Files you have downloaded are not affected.</p>
    <p>These periods cover the application itself. Anthropic, Vercel, Upstash and Google apply their own retention rules to data they process.</p>
  </> },
  { id: 'security', title: 'Security and access', body: <>
    <List>
      <li>Client data and reports are available only after sign-in, and the server checks the session on every request for data.</li>
      <li>Traffic to the application, and between it and Google, Anthropic and Upstash, is encrypted (HTTPS).</li>
      <li>Google credentials and other keys are stored as protected server settings. They are never sent to the browser.</li>
      <li>Google access is read-only.</li>
      <li>Ask AI data is tied to the session that created it, and other sessions cannot open it.</li>
      <li>Repeated failed sign-ins are blocked temporarily.</li>
    </List>
    <p>No system is completely secure, and we cannot guarantee absolute security.</p>
  </> },
  { id: 'limited-use', title: 'Google API Services User Data Policy', body: <p>Our use of information received from Google APIs, and any transfer of that information to another application or service, will adhere to the <External href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</External>, including the Limited Use requirements. We transfer Google data to the providers named above only to provide the reporting features described in this policy, for security, or to comply with the law.</p> },
  { id: 'revoke', title: 'How to withdraw Google access', body: <>
    <p><strong>Search Console (in use).</strong> An owner of the property can remove our service account at any time in Search Console, under Settings, then Users and permissions.</p>
    <p><strong>Google Analytics 4 (planned).</strong> Once this connection exists, the person who connected it will be able to withdraw access on the <External href="https://myaccount.google.com/linkedapps">linked apps page of their Google Account</External>: select this application, then remove its access.</p>
    <p>After access is withdrawn, the application can no longer retrieve new data. Temporary copies expire as described under <a className={link} href="#retention">How long data is kept</a>.</p>
  </> },
  { id: 'deletion', title: 'How to request deletion or ask a question', body: <>
    <p>To ask for data to be deleted, or to ask about this policy, contact <Contact />. Please tell us which client workspace your request is about. We may need to confirm that you are authorized to make the request.</p>
  </> },
  { id: 'changes', title: 'Changes to this policy', body: <p>We will update this page when the application&apos;s data practices change, and change the date at the top. If we change how we use Google user data, we will tell affected users and ask for their consent where Google&apos;s policy requires it.</p> },
];

export default function PrivacyPage() {
  return <div className="min-h-screen px-4 py-6 sm:px-8 sm:py-10">
    <div className="mx-auto max-w-[1080px]">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <LeadWalnutLogo />
        <Link href="/" className="inline-flex min-h-11 items-center rounded-lg border border-[#dce4dc] bg-white px-4 font-semibold hover:border-[#9eb9ad]">Back to sign in</Link>
      </header>
      <main className="mt-6 rounded-xl border border-edge bg-white p-5 shadow-[0_1px_2px_#102b2208] sm:p-10">
        <h1 className="font-display text-[32px] leading-tight font-extrabold tracking-tight">Privacy Policy</h1>
        <p className="mt-2 text-muted">LeadWalnut Reporting Dashboard. Last updated: {DETAILS.lastUpdated}</p>
        <p className="mt-5 max-w-[72ch] text-base leading-7">This policy explains what data the application accesses, why, who else processes it, and how long it is kept. Sections marked <em className="not-italic font-semibold">Planned</em> describe features that are not active yet.</p>
        <div className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[230px_minmax(0,1fr)]">
          <nav aria-label="On this page" className="lg:sticky lg:top-8 lg:self-start">
            <h2 className="font-display text-base font-bold">On this page</h2>
            <ul className="mt-2 border-l border-edge">{SECTIONS.map(section => <li key={section.id}><a href={`#${section.id}`} className="-ml-px block border-l-2 border-transparent py-1.5 pl-3 leading-5 text-muted hover:border-[#176655] hover:text-ink">{section.title}</a></li>)}</ul>
          </nav>
          <div className="min-w-0 max-w-[72ch] space-y-9">
            {SECTIONS.map(section => <section key={section.id} id={section.id} aria-labelledby={`${section.id}-title`} className="scroll-mt-6">
              <h2 id={`${section.id}-title`} className="font-display text-xl leading-snug font-bold tracking-tight">{section.title}{section.status && <Status planned={section.planned} />}</h2>
              <div className="mt-3 space-y-3 text-[15px] leading-7 [&_code]:rounded [&_code]:bg-[#edf4ed] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-[13px]">{section.body}</div>
            </section>)}
          </div>
        </div>
      </main>
    </div>
  </div>;
}
