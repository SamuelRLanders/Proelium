export function HomeScreen() {
  return (
    <main className="home">
      <h1 className="home-title">Proelium</h1>
      <nav className="home-actions" aria-label="Main">
        {/* Placeholders: wire up once the fleet editor and battle screen exist. */}
        <button type="button" className="pill">My Fleet</button>
        <button type="button" className="pill">Battle</button>
      </nav>
    </main>
  );
}
