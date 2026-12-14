import type { Metadata } from 'next';
import './globals.css';
import './approved.css';

export const metadata: Metadata = {
  title: 'Fortinet SEO & Marketing Intelligence',
  description: 'Live Fortinet search performance and dynamic marketing reporting.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
