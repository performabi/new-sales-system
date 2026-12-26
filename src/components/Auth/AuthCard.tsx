/** The centred box every sign-in screen uses. */
export default function AuthCard({ icon, title, text, children }: { icon: string; title: string; text?: string; children?: React.ReactNode }) {
  return (
    <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
      <div className="card" style={{ maxWidth: '400px', width: '100%' }}>
        <div style={{ textAlign: 'center', marginBottom: '28px' }}>
          <div aria-hidden style={{ fontSize: '3rem', marginBottom: '16px' }}>{icon}</div>
          <h1 style={{ fontSize: '1.5rem' }}>{title}</h1>
          {text && <p style={{ marginTop: '8px', color: 'var(--text-muted)' }}>{text}</p>}
        </div>
        {children}
      </div>
    </main>
  );
}
