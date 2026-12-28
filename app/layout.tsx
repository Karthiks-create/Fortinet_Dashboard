import type { Metadata } from 'next';
import './globals.css';
import './approved.css';

export const metadata: Metadata = {
  // Public: also sent to visitors who are not signed in, so no client is named here.
  title: 'LeadWalnut Reporting Dashboard',
  description: 'Private search performance reporting for marketing teams and their clients.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
